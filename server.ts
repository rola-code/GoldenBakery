import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  BAKERY_ADDONS,
  BAKERY_PRODUCTS,
  sanitizeAiRecommendation,
} from './src/data/bakeryData.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;
const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildCatalogInstruction(): string {
  const productsText = BAKERY_PRODUCTS.map(
    (p) =>
      `- id: "${p.id}" | name: "${p.name}" (${p.arabicTitle}) | category: ${p.category} | price: ${p.price} SAR | description: ${p.description}`,
  ).join('\n');

  const addonsText = BAKERY_ADDONS.map(
    (a) =>
      `- id: "${a.id}" | name: "${a.name}" | pricePerUnit: ${a.pricePerUnit} SAR | description: ${a.description}`,
  ).join('\n');

  return `أنت مستشار طلبات ذكي في مخبز Golden Bakery.
مهمتك هي مساعدة العميل في اختيار أنسب منتج واحد وكمية وإضافات من القائمة المتوفرة فقط أدناه، بالاعتماد على وصف العميل لطلبه أو مناسبته.

قائمة المنتجات المتاحة:
${productsText}

قائمة الإضافات المتاحة:
${addonsText}

القواعد الصارمة:
1. اختر productId واحداً فقط من المعرّفات المذكورة أعلاه.
2. حدد quantity كعدد صحيح بين 1 و 500 يتناسب مع طلب العميل (أو 1-6 إذا لم يذكر عدداً محدداً).
3. اختر صفر أو أكثر من addonIds من القائمة أعلاه فقط. إذا طلب العميل بدون إضافات أو لم تناسب الإضافات، أرجع مصفوفة فارغة [].
4. اكتب reason باللغة العربية الفصحى السلسة في جملة أو جملتين قصيرتين توضّح سبب ملاءمة هذا الترشيح لطلب العميل دون ذكر أرقام أسعار نهائية.`;
}

function extractErrorInfo(error: unknown): {
  status: number | undefined;
  message: string;
  code: string | number | undefined;
} {
  const errObj = error as {
    status?: number;
    code?: number | string;
    message?: string;
    error?: { code?: number; status?: string; message?: string };
  };
  const status =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.error?.code === 'number'
        ? errObj.error.code
        : undefined;
  const message =
    errObj?.message || errObj?.error?.message || String(error ?? '');
  const code = errObj?.code ?? errObj?.error?.status;
  return { status, message, code };
}

function isModelOverload503(error: unknown): boolean {
  const { status, message, code } = extractErrorInfo(error);
  const upperMsg = message.toUpperCase();
  const upperCode = typeof code === 'string' ? code.toUpperCase() : '';
  return (
    status === 503 ||
    upperCode === 'UNAVAILABLE' ||
    upperMsg.includes('503') ||
    upperMsg.includes('UNAVAILABLE') ||
    upperMsg.includes('OVERLOADED') ||
    upperMsg.includes('HIGH DEMAND')
  );
}

function isTransientError(error: unknown): boolean {
  const { status, message } = extractErrorInfo(error);
  if (isModelOverload503(error)) {
    return true;
  }
  if (status && [500, 502, 504].includes(status)) {
    return true;
  }
  const msg = message.toUpperCase();
  return (
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('FETCH FAILED')
  );
}

async function generateRecommendationWithRetry(
  generateFn: (preferenceText: string) => Promise<{ text?: string }>,
  preferenceText: string,
) {
  const delaysMs = [500];
  let lastError: unknown;

  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      return await generateFn(preferenceText);
    } catch (error) {
      lastError = error;
      if (attempt < delaysMs.length && isTransientError(error)) {
        await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

export interface CreateAppOptions {
  generateRecommendation?: (preferenceText: string) => Promise<{ text?: string }>;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.post('/api/quote-recommendation', async (req, res) => {
    const rawText = req.body?.preferenceText;
    const preferenceText = typeof rawText === 'string' ? rawText.trim() : '';

    if (preferenceText.length < 3) {
      res.status(400).json({
        error: 'يرجى كتابة وصف واضح لطلبك أو مناسبتك (3 أحرف على الأقل).',
        retryable: false,
      });
      return;
    }

    if (preferenceText.length > 300) {
      res.status(400).json({
        error: 'الوصف طويل جداً، يرجى اختصاره إلى 300 حرف كحد أقصى.',
        retryable: false,
      });
      return;
    }

    const customGenerator = options.generateRecommendation;
    const ai = customGenerator ? null : getGeminiClient();

    if (!customGenerator && !ai) {
      res.status(500).json({
        error:
          'مفتاح Gemini API غير مهيأ على الخادم. يرجى إضافة مفتاح مجاني في لوحة Settings > Secrets.',
        retryable: false,
      });
      return;
    }

    const runGenerate =
      customGenerator ??
      ((text: string) =>
        ai!.models.generateContent({
          model: MODEL_NAME,
          contents: `وصف العميل: ${text}`,
          config: {
            systemInstruction: buildCatalogInstruction(),
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                productId: {
                  type: Type.STRING,
                  description: 'Valid product id from the Golden Bakery catalog.',
                },
                quantity: {
                  type: Type.INTEGER,
                  description: 'Recommended integer quantity between 1 and 500.',
                },
                addonIds: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description:
                    'Zero or more valid addon ids from the Golden Bakery catalog.',
                },
                reason: {
                  type: Type.STRING,
                  description:
                    'Brief Arabic explanation of why this combination fits the request.',
                },
              },
              required: ['productId', 'quantity', 'addonIds', 'reason'],
            },
          },
        }));

    try {
      const response = await generateRecommendationWithRetry(
        runGenerate,
        preferenceText,
      );

      const rawJson = (response.text ?? '').trim();
      if (!rawJson) {
        res.status(502).json({
          error: 'لم يرد المستشار الذكي بنتيجة صالحة. يرجى إعادة المحاولة.',
          retryable: true,
        });
        return;
      }

      const parsed = JSON.parse(rawJson);
      const recommendation = sanitizeAiRecommendation(parsed);

      if (!recommendation) {
        res.status(502).json({
          error:
            'تعذر مطابقة الاقتراح مع قائمة المخبز الحالية. يرجى إعادة المحاولة بوصف أوضح.',
          retryable: true,
        });
        return;
      }

      res.json({ recommendation });
    } catch (error: unknown) {
      const { status, message, code } = extractErrorInfo(error);
      console.error('[Gemini API Error]', {
        model: MODEL_NAME,
        hasKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
        status,
        code,
        message,
      });

      if (
        status === 400 ||
        status === 403 ||
        message.includes('API_KEY_INVALID') ||
        message.includes('PERMISSION_DENIED')
      ) {
        res.status(502).json({
          error:
            'تعذر التحقق من صلاحية مفتاح Gemini API على الخادم. يرجى مراجعة المفتاح في لوحة Settings > Secrets.',
          retryable: false,
          upstreamStatus: status ?? 403,
        });
        return;
      }

      if (status === 404 || message.includes('NOT_FOUND')) {
        res.status(502).json({
          error:
            'النموذج المطلوب (gemini-4-hydrogen) غير متاح حالياً عبر مفتاح API المستخدم.',
          retryable: false,
          upstreamStatus: status ?? 404,
        });
        return;
      }

      if (status === 429 || message.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error:
            'تم الوصول إلى حد الاستخدام المجاني المؤقت (Free Tier). يرجى الانتظار قليلاً ثم إعادة المحاولة.',
          retryable: true,
          upstreamStatus: 429,
          upstreamDetail: message.slice(0, 300),
        });
        return;
      }

      if (isModelOverload503(error)) {
        res.status(503).json({
          error:
            'النموذج يشهد ضغطاً مرتفعاً حالياً (خطأ 503). يرجى إعادة المحاولة أو إعادة التحميل بعد لحظات.',
          retryable: true,
          upstreamStatus: status ?? 503,
          upstreamDetail: message.slice(0, 300),
        });
        return;
      }

      res.status(502).json({
        error: 'حدث خطأ أثناء الاتصال بالمستشار الذكي. يرجى إعادة المحاولة.',
        retryable: true,
        upstreamStatus: status ?? 502,
        upstreamDetail: message.slice(0, 300),
      });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Golden Bakery server running at http://localhost:${PORT}`);
  });
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

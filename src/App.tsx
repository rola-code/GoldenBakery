import { useState } from 'react';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { ProductCatalog } from './components/ProductCatalog';
import { QuoteCalculator } from './components/QuoteCalculator';
import { CraftsmanshipSection } from './components/CraftsmanshipSection';
import { Footer } from './components/Footer';
import { BakeryProduct } from './data/bakeryData';

export default function App() {
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [quantityRaw, setQuantityRaw] = useState<string>('1');
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>([]);

  const scrollToQuote = () => {
    const quoteEl = document.getElementById('quote');
    if (quoteEl) {
      quoteEl.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleSelectProductFromCatalog = (product: BakeryProduct) => {
    setSelectedProductId(product.id);
    scrollToQuote();
  };

  const handleToggleAddon = (addonId: string) => {
    setSelectedAddonIds((prev) =>
      prev.includes(addonId)
        ? prev.filter((id) => id !== addonId)
        : [...prev, addonId],
    );
  };

  const handleReset = () => {
    setSelectedProductId('');
    setQuantityRaw('1');
    setSelectedAddonIds([]);
  };

  const handleApplyRecommendation = (
    productId: string,
    quantity: number,
    addonIds: string[],
  ) => {
    setSelectedProductId(productId);
    setQuantityRaw(String(quantity));
    setSelectedAddonIds(addonIds);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#1C1917]">
      <Navbar onQuoteClick={scrollToQuote} />
      <main className="flex-1">
        <HeroSection onStartQuote={scrollToQuote} />
        <ProductCatalog
          selectedProductId={selectedProductId}
          onSelectProduct={handleSelectProductFromCatalog}
        />
        <QuoteCalculator
          productId={selectedProductId}
          quantityRaw={quantityRaw}
          selectedAddonIds={selectedAddonIds}
          onProductChange={setSelectedProductId}
          onQuantityChange={setQuantityRaw}
          onToggleAddon={handleToggleAddon}
          onApplyRecommendation={handleApplyRecommendation}
          onReset={handleReset}
        />
        <CraftsmanshipSection />
      </main>
      <Footer />
    </div>
  );
}

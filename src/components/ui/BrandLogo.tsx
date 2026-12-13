export function BrandLogo({ size = 'md', showWordmark = true }: { size?: 'sm' | 'md' | 'lg'; showWordmark?: boolean }) {
  const dims = size === 'sm' ? 'w-8 h-8' : size === 'lg' ? 'w-12 h-12' : 'w-10 h-10';
  const textSize = size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-lg';

  return (
    <div className="flex items-center gap-2.5 select-none">
      <img src="/logo.svg" alt="Welcome_game Logo" className={`${dims} rounded-xl shadow-glow shrink-0`} />
      {showWordmark && (
        <div className="leading-none">
          <span className={`font-display font-bold tracking-tight ${textSize} text-gradient`}>
            Welcome_game
          </span>
          <span className="block text-[10px] font-medium uppercase tracking-[0.2em] text-slate-400 mt-0.5">
            Voice &amp; Social Arena
          </span>
        </div>
      )}
    </div>
  );
}

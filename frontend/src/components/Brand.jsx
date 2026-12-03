export const BrandMark = ({ className = "h-9 w-9" }) => (
  <svg className={className} viewBox="0 0 44 44" fill="none" aria-hidden>
    <rect x="1" y="1" width="42" height="42" rx="11" fill="url(#lwe-g)" />
    <path d="M10 12V31H33" stroke="#fff" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M15.5 14L19 25L23 16L27 25L31 14" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity=".92" />
    <defs><linearGradient id="lwe-g" x1="0" y1="0" x2="44" y2="44"><stop stopColor="#4F46E5" /><stop offset="1" stopColor="#7C3AED" /></linearGradient></defs>
  </svg>
);

export function BrandLockup({ collapsed }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark className="h-10 w-10 shrink-0" />
      {!collapsed && (
        <div className="leading-tight">
          <div className="flex items-baseline gap-1.5"><span className="text-xl font-black tracking-tight text-slate-900">LWE</span><span className="text-xl font-black tracking-tight text-indigo-600">CRM</span></div>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Medical Tourism</p>
        </div>
      )}
    </div>
  );
}

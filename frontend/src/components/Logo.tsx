export function Logo({ size = 30, name }: { size?: number; name?: string }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="relative inline-flex">
        <img src="/favicon.svg" width={size} height={size} alt="" className="drop-shadow-[0_6px_14px_rgba(168,85,247,0.45)]" />
      </span>
      {name ? (
        <span className="text-lg font-extrabold tracking-tight">{name}</span>
      ) : (
        <span className="text-lg font-extrabold tracking-tight">
          Clip<span className="text-grad">Karo</span>
        </span>
      )}
    </span>
  );
}

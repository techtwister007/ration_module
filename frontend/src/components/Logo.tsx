export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <img src="/favicon.svg" width={size} height={size} alt="" />
      <span className="text-lg font-extrabold tracking-tight">
        Clip<span className="text-grad">Karo</span>
      </span>
    </span>
  );
}

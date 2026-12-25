export function LogoMark({ size = 26 }: { size?: number }) {
  return (
    <img
      src="/brand/abhihideveloper-mark.svg"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      style={{ display: "block", borderRadius: Math.max(4, Math.round(size * 0.22)), objectFit: "cover" }}
    />
  );
}

export function LogoLockup({ size = 24 }: { size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
      <LogoMark size={size} />
      <span style={{ fontWeight: 700, letterSpacing: "0.01em", fontSize: Math.max(13, Math.min(18, size * 0.62)) }}>ABHIBHIDEVELOPER</span>
    </span>
  );
}

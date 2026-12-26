export function LogoMark({ size = 26 }: { size?: number }) {
  return (
    <img
      src="/brand/abhihideveloper-logo.png"
      width={size}
      height={size}
      alt="ABHIBHI DEVELOPERS"
      style={{ display: "block", borderRadius: Math.max(5, Math.round(size * 0.22)), objectFit: "cover", flex: "0 0 auto" }}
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

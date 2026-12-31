import { authenticator } from "otplib";
import QRCode from "qrcode";
import { getAdminTotpConfig } from "../config";

export interface GeneratedTotpSecret {
  secret: string;
  uri: string;
  qrDataUrl: string;
}

/** Generate a 20-byte base32 TOTP secret plus otpauth URI and server-rendered QR data URL. */
export async function generateSecret(
  accountName: string,
  issuer?: string,
  options: { digits?: number; period?: number; secret?: string } = {},
): Promise<GeneratedTotpSecret> {
  const config = getAdminTotpConfig();
  const resolvedIssuer = issuer ?? config.issuer;
  const digits = options.digits ?? config.digits;
  const period = options.period ?? config.period;
  const secret = options.secret ?? authenticator.generateSecret(20);
  const instance = authenticator.clone({ digits, step: period });
  const uri = instance.keyuri(accountName, resolvedIssuer, secret);
  const qrDataUrl = await QRCode.toDataURL(uri, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 280,
  });
  return { secret, uri, qrDataUrl };
}

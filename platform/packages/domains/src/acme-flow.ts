import { AcmeClient, dns01TxtValue, type AcmeAccount } from "./index";

export interface Dns01ChallengePlan {
  domain: string;
  orderUrl: string;
  authorizationUrl: string;
  challengeUrl: string;
  token: string;
  txtRecordName: string;
  txtRecordValue: string;
}

/**
 * Starts a real ACME order and returns the exact DNS-01 TXT record the user
 * must publish. Nothing is marked verified until ACME status confirms it.
 */
export async function startDns01Challenge(client: AcmeClient, account: AcmeAccount, domain: string): Promise<Dns01ChallengePlan> {
  const order = await client.createOrder(account, [domain]);
  const authorizationUrl = order.authorizations[0];
  if (!authorizationUrl) throw new Error("ACME order returned no authorization URL.");
  const challenge = await client.getAuthorizationChallenge(account, authorizationUrl);
  return {
    domain,
    orderUrl: order.orderUrl,
    authorizationUrl,
    challengeUrl: challenge.challengeUrl,
    token: challenge.token,
    txtRecordName: `_acme-challenge.${domain}`,
    txtRecordValue: dns01TxtValue(challenge.token, account),
  };
}

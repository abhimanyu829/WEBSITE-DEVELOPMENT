import { ConnectorVault } from "@getlayers/connectors";

/** Shared AES-256-GCM vault configured through CONNECTOR_VAULT_KEY. */
export function connectorsVault(): ConnectorVault {
  return new ConnectorVault();
}

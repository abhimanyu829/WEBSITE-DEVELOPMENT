export const SOCIAL_AUTH_PROVIDERS = [
  {
    id: "google",
    label: "Continue with Google",
    strategy: "oauth_google",
    icon: "google",
  },
  {
    id: "github",
    label: "Continue with GitHub",
    strategy: "oauth_github",
    icon: "github",
  },
] as const;

export type SocialAuthProvider = (typeof SOCIAL_AUTH_PROVIDERS)[number];
export type SocialAuthStrategy = SocialAuthProvider["strategy"];

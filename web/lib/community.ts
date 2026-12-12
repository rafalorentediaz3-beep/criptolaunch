export const COMMUNITY_X_URL = "https://x.com/Football_Heads";
const suppliedEmail = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "";
export const CONTACT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suppliedEmail) ? suppliedEmail : "";

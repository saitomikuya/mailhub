export const REPO_URL = "https://github.com/saitomikuya/mailhub";
export const SETUP_GUIDE_URL = `${REPO_URL}/blob/main/docs/SETUP_GUIDE.md`;

export const SETUP_GUIDE_SECTIONS = {
  overview: SETUP_GUIDE_URL,
  site: `${SETUP_GUIDE_URL}#site`,
  gmail: `${SETUP_GUIDE_URL}#gmail`,
  outlook: `${SETUP_GUIDE_URL}#outlook`,
  webhook: `${SETUP_GUIDE_URL}#cloudflare`,
} as const;

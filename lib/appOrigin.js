const { URL } = require("node:url");

function getAppOrigin(env, fallback = "") {
  const configured = env.APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : fallback);

  try {
    const url = new URL(configured);
    if (url.protocol !== "https:" || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function getMiniAppUrl(path) {
  const origin = getAppOrigin(process.env, "https://toki-clone.vercel.app");
  return origin ? new URL(path, origin).href : null;
}

module.exports = { getAppOrigin, getMiniAppUrl };

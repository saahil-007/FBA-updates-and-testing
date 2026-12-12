const DEFAULT_API_URL = "https://saahil007-fba-backend-updates.hf.space";

const getApiUrl = () => {
  const envUrl = import.meta.env.VITE_API_URL || DEFAULT_API_URL;
  // Remove trailing slashes to prevent double slashes in API calls
  return envUrl.replace(/\/+$/, "");
};

export const API_URL = getApiUrl();

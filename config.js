// Sampling Desk – configuration
// Same Supabase project as the yarn tracker (gopi-yarn).
// The publishable key is safe here; NEVER put the secret / service_role key in this file.
window.APP_CONFIG = {
  SUPABASE_URL: "https://kvfzdacnodujzzirqook.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_-fKvS990opwSk3TUEImcqg_A_CY-bc4",

  COMPANY: "Gopi Knitts",
  // Mills you send samples to (more get added automatically as you type new ones)
  MILLS: [],
  // Default days a mill takes to return a sample (sets the "expected back" date)
  MILL_RETURN_DAYS: 10,
  // Flag a sample as slow if it's still in development after this many days
  DEV_ALERT_DAYS: 5
};

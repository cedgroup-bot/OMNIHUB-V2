// OmniHub Supabase browser client.
// This is a publishable key; never put a service_role or secret key in this file.
(() => {
  if (!window.supabase?.createClient) {
    console.error('Supabase SDK did not load. Check the network connection.');
    return;
  }
  const SUPABASE_URL = 'https://qpnxgyqeswgqgdrqhpqz.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_1jd78myoIq6gtrBioUMZHg_lslIWNXv';
  window.omniSupabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
})();

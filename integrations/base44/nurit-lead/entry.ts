import { createNuritLeadSender } from './handler.js';

// Deploy in the Base44 landing-page project only after an authorized cutover.
// Configure the same HMAC secret on the receiving Supabase function and here.
Deno.serve(createNuritLeadSender({ secret: Deno.env.get('LANDING_LEADS_WEBHOOK_SECRET') }));

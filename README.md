# SBI FlexiCRM

A React and Vite CRM for managers and telecallers. Managers can import spreadsheets, assign leads and manage staff. Telecallers can manage assigned leads, record outcomes, add manual contacts and schedule follow-ups.

## Run locally

1. Install Node.js and run `npm ci`.
2. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the intended Supabase project. Use the publishable/anon key, never a service-role key in the frontend.
3. Run `npm run dev` and open the URL printed by Vite.

The application relies on the existing Supabase database, authentication configuration, CRM tables, RPCs and the `crm-vercel` Edge Function. The SQL files here are incremental pieces, not a complete database bootstrap. A fresh Supabase project will need its schema, functions, staff accounts and authorization configured before this frontend works.

## Checks

Run `npm run typecheck`, `npm run build` and `node --test workflow-verification.test.mjs`.

## Reminders

Manual follow-up reminders appear while the CRM page is open. Browser notifications require user permission and a supported browser; they are not a background delivery service.

## Deployment

Vercel builds the Vite frontend. Configure the Vite variables in Vercel; the privileged Supabase Edge Function uses server-side credentials that must never be placed in browser variables or committed to Git.

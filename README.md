# Brigotta Water

Monthly water billing for a tank supplier: customers, bills, full and part payments, debts, receipts and WhatsApp reminders.
Plain HTML, CSS and JavaScript. No build step. Database and login by Supabase, hosting by Vercel.

## Set up (once)

**1. Supabase**
1. Create a new project (keep it separate from your other systems).
2. SQL Editor → paste all of `supabase/schema.sql` → Run.
   If the app was already set up, run the updated file again to add optional monthly charges and preserve charge details on new bills.
3. Authentication → Users → Add user: his email and a strong password, with "Auto Confirm User" ticked.
4. Authentication → Sign In / Providers → turn **off** "Allow new users to sign up".
5. Authentication → URL Configuration → set the Site URL to the Vercel address. Add `https://YOUR-APP.vercel.app/**` under Redirect URLs as well, replacing it with your actual Vercel domain.
6. Project Settings → API: copy the Project URL and the `anon` (or publishable) key into `config.js`.
   These are public browser settings; Vercel does not need environment variables for them. Never put the `service_role` or secret key in the app.

**2. Deploy the secure team function**
Install the Supabase CLI, then from this project folder run:

    supabase login
    supabase link --project-ref YOUR-PROJECT-REF
    supabase functions deploy manage-team

The function uses Supabase's server-side environment and checks the signed-in user's role before inviting, changing roles, or removing access. Do not copy a service-role key into `config.js` or Vercel.
Set the invite return address, then deploy the function:

    npx supabase secrets set APP_SITE_URL=https://YOUR-APP.vercel.app
    npx supabase functions deploy manage-team

**3. GitHub**

    git init
    git add .
    git commit -m "Brigotta Water"
    git branch -M main
    git remote add origin https://github.com/YOUR-NAME/brigotta-water.git
    git push -u origin main

**4. Vercel**
Add New → Project → import the repository. Framework preset: **Other**. Leave the build command empty. Deploy.

**5. On the phone**
Open the Vercel link and use the app's **Install app** button or your browser menu → "Add to Home screen".

## Team access
- In Settings → Team, an owner or manager can invite by email, assign Staff or Manager, change roles, and remove access.
- Removing a member blocks their account from signing in. To reinstate them, use **Send new setup email**; Supabase sends a password-reset/setup email to their existing account, and the manager can choose their role again.
- Managers have owner-equivalent business and team permissions. Staff can work with customers, bills, and payments, but cannot change business settings or manage the team.
- Invitees open the email link and must enter their name and choose/confirm a password on the setup screen before they can use the app. Set `APP_SITE_URL` and allow the Vercel URL in Supabase Auth Redirect URLs so the link returns to this screen.
- If Supabase's default email delivery does not send invitations to your staff, configure a custom SMTP provider in Supabase Auth.
- The app supports offline work, so a removed member's already-downloaded records may remain on that phone while it is offline. Have removed members connect to the internet and sign out; protect or clear any device that is no longer trusted.

## Optional charges and customer history
- Managers can add any number of fixed monthly charges in Settings. Each saved charge is added to every customer's new monthly bill; old bill amounts are unchanged, and new bills retain their charge details.
- Use **Print customer histories / Save as PDF** in Settings to print a separate customer history section for each customer. In the print dialog, choose **Save as PDF**.

## Before handing over
- Sign in on the live link, add a test customer, save a bill and a part payment, then refresh and check they are still there.
- Test records with money on them cannot be deleted in the app. Clear them in SQL Editor before he starts:
  `delete from payments; delete from bills; delete from customers;` (this wipes **all** records, so only do it before real use).
- A free Supabase project pauses after a period without use; open the dashboard to restore it. Use "Download all customers and balances" in Settings regularly as a backup.

## Working without internet
- He must sign in **once with internet** on each phone. After that the app opens offline.
- Offline he can add customers, make bills and take money. A bar shows how many changes are waiting; they send when the app is open and internet returns.
- Until they are sent, changes exist only on that phone. Do not clear browser data, and connect at least once a day if possible.
- With two phones, one cannot see the other's offline changes until both have synced, so avoid recording the same payment on both.
- After editing any app file, change `VERSION` in `sw.js`.

## Try without a database
Add `?demo` to the address for made-up sample data.
To run on your computer: `python3 -m http.server` then open http://localhost:8000/?demo

## Check the money maths
    node --test

## How money is worked out
- Balance = old debt + all bills − all payments that are not cancelled.
- A payment clears the oldest debt first. Extra money carries forward to later bills.
- Water used = new meter reading − last reading. Bill = water used × price per unit.
- Months are billed in order. Only a customer's latest bill can be removed.
- A price change affects new bills only. Each customer keeps their own price, edited on their page.
- If you set up the database with an earlier version, run `supabase/schema.sql` again.
- One bill per customer per month.

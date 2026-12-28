# Brigotta Water

Monthly water billing for a tank supplier: customers, bills, full and part payments, debts, receipts and WhatsApp reminders.
Plain HTML, CSS and JavaScript. No build step. Database and login by Supabase, hosting by Vercel.

## Set up (once)

**1. Supabase**
1. Create a new project (keep it separate from your other systems).
2. SQL Editor → paste all of `supabase/schema.sql` → Run.
3. Authentication → Users → Add user: his email and a strong password, with "Auto Confirm User" ticked.
4. Authentication → Sign In / Providers → turn **off** "Allow new users to sign up".
5. Project Settings → API: copy the Project URL and the `anon` (or publishable) key into `config.js`.
   Never use the `service_role` or secret key.

**2. GitHub**

    git init
    git add .
    git commit -m "Brigotta Water"
    git branch -M main
    git remote add origin https://github.com/YOUR-NAME/brigotta-water.git
    git push -u origin main

**3. Vercel**
Add New → Project → import the repository. Framework preset: **Other**. Leave the build command empty. Deploy.

**4. On his phone**
Open the Vercel link, sign in, then use the browser menu → "Add to Home screen".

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

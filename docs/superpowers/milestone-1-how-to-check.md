# Milestone 1: how to check it

All of Milestone 1's work is on the git branch `feature/site-management`. `main` is unchanged.
The project folder is already on that branch.

## What changed that you can see

Nothing should look different. The public website is now drawn from saved site content
instead of from text written into the code, and the goal of this milestone was for it to look
and read exactly like before. The screens for editing that content come in Milestone 2.

## Option A: demo mode (safe, no database)

1. Open a terminal in the project folder and run:

   ```
   npm run preview
   ```

2. Open http://localhost:3100 in your browser and compare it with how the site looks today:
   - the homepage hero and its four dish photos
   - the green info band (plates and utensils, order-ahead hours, phone)
   - the menu categories, "Crowd-pleasing trays", "How ordering works", "Find us"
   - the header links (Menu, Weekly meals, How it works, Contact) and the footer
3. Sign in as a customer (`customer.demo@gmail.com`, password `demo-password-123`), add a tray to
   the cart and open Checkout. The payment options should read Cash on Delivery, GCash,
   Bank Transfer, Cash, with Cash on Delivery selected.
4. Stop the demo with Ctrl+C in the terminal. Demo data resets every time it starts.

The weekly meals page shows an error in demo mode. That was already true before this work,
because the demo has no weekly menu data. It is unrelated to Milestone 1.

## Option B: your real database

This adds the new tables (database update `007`) to your SQL Server database.

1. **Back up the database first.** In SSMS, right-click the database, then Tasks, then Back Up.
2. Run:

   ```
   npm run migrate
   npm run seed:site
   npm start
   ```

   `migrate` should print `applied 007_site_content.sql`, and `seed:site` should print
   `site: revision 1 live`.
3. Open http://localhost:3000 and check the same things as in Option A.

If you'd rather I do Option B on a separate copy of the database first, so your real one is
never touched, tell me and I'll ask before running anything.

## Automated checks run so far

- `npm test`: 336 passing, 0 failing (241 originally).
- `npm run check`: all JavaScript parses.
- Browser suites (`npm run e2e` with `npm run preview` running): customer, console and the new
  site suite all pass. The site suite also checks that code typed into a text field shows up
  as plain text and never runs.

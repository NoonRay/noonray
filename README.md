# NoonRay Portal – Security setup

The website code is now protected (no passwords in the code, HTML injection blocked,
role checks, login lockout after 5 wrong attempts, security headers).
**Your data is only fully protected after you finish the 4 steps below in the Firebase Console.**
Until then the site keeps working exactly as before.

Firebase Console: https://console.firebase.google.com → project **noonray-db777**

---

## Step 1 – Turn on secure login (do this first)

1. **Build → Authentication → Get started** (if shown)
2. **Sign-in method** tab → **Email/Password** → **Enable** → **Save**
   (leave "Email link" OFF)

## Step 2 – Upload the new website files to GitHub

Upload these changed/new files: `app.js`, `firebase.js`, `payslip.js`, `styles.css`,
`index.html`, `login.html`, `admin.html`, `employee.html`, `dashboard.html`, `README.md`, `firestore.rules`.

**Do NOT upload the `_backup_before_security_update` folder** – it contains the old code with passwords.

## Step 3 – Everyone logs in once

* Each person logs in **once with their usual username and password** (nothing changes for them).
  This automatically creates their secure Firebase login – you will see them appear under
  Authentication → Users.
* Do this the same day you upload the files.

When everyone has logged in once:

1. Authentication → **Settings** → **User actions** → untick **"Enable create (sign-up)"** → Save.
2. In `app.js` change `const ALLOW_FIRST_LOGIN_SETUP = true;` to `false` and upload `app.js` again.

Note: the current passwords were visible in the public GitHub code/history. To give someone a new
password, see "Forgotten password / new password" below.

## Step 4 – Lock the database (the most important step)

Firestore Database → **Rules** → delete everything → paste the full contents of
**`firestore.rules`** → **Publish**.

The old rule (`allow read, write: if true;`) let **anyone on the internet** read and change
all tasks, attendance, leaves and **payslips/salary details**. The new rules:

| Data | Admin | Employee | Public |
|---|---|---|---|
| Tasks | everything | see own, update status/remarks only | – |
| Attendance | everything | see own; check-in/out **today only, server time only** | – |
| Leaves | everything | see own, apply (Pending only) | – |
| Payslips | everything | see own only | – |
| Salary reference | everything | – | – |
| Projects / Drive folder list / payslip letterhead | everything | read | – |
| Home-page clock sync | – | – | timestamp only |

Publish the rules **only after Step 1–3** (otherwise people without a Firebase login would see empty pages). If something breaks, you can temporarily paste the old rule back.

---

## Adding a new employee (after setup)

1. `app.js` → `users` list: add
   `{ email: "newname", name: "Full Name", role: "employee", joiningDate: "2027-01-05", pwHash: "" },`
2. `firestore.rules` → `staff()` list: add
   `'newname@noonray-db777.firebaseapp.com': {'name': 'Full Name', 'role': 'employee'},`
   (the name must match **exactly**, including spaces) → Publish.
3. Firebase → Authentication → Users → **Add user**
   * Email: `newname@noonray-db777.firebaseapp.com`
   * Password: `NoonRay#` followed by their password (e.g. password `Welcome2027` → `NoonRay#Welcome2027`)
4. Also add them to the drive folder list in `toggleCreateFolderForm()` in `app.js` (as before).

## Forgotten password / new password

Authentication → Users → find `username@noonray-db777.firebaseapp.com` → ⋮ → **Delete account**,
then **Add user** again with the same email and password `NoonRay#` + the new password
(e.g. new password `Welcome2027` → enter `NoonRay#Welcome2027`). They log in with `Welcome2027`.

## Holidays for next year

`app.js` → `HOLIDAY_LIST_BY_YEAR`. 2026 and 2027 are filled in. Before 2028 starts, add a
`2028: [...]` list in the same format. Attendance, leave counting, the home-page calendar
highlight and the holiday list all update automatically.

## The TL role

A **TL** can assign tasks to any employee/intern and create drive folders for anyone,
but sees **only** the tasks they assigned and the folders they created. They don't see
attendance, leaves, payslips, or other people's tasks. Admin still sees everything.

**To make someone a TL** (an existing person or a new one), set their role to `TL` in
three places, spelling the name identically:

1. `app.js` -> `users` list: `role: "TL"`
2. `app.js` -> `employeeList` inside `toggleCreateFolderForm`: leave them OFF this list
   (that list is only people a folder can be shared *with*; a TL is a creator, not a target).
3. `firestore.rules` -> `staff()`: `'username@noonray-db777.firebaseapp.com': {'name': '...', 'role': 'TL'},`

Then upload `app.js` + `firestore.rules`, publish the rules, and set their Firebase password
the usual way (`NoonRay#` + password). They log in and land on the Tasks/Drive page.

Old tasks created before this change have no "assigned by" tag, so a TL won't see them.
That's expected - a TL only ever sees tasks they personally assigned. Admin sees all of them.

## Optional extra hardening

* Google Cloud Console → APIs & Services → Credentials → the "Browser key" → **Application
  restrictions: Websites** → add `https://noonray.github.io/*` (and your local test address).
* The file server `drive.co-doc.in` has no login check of its own – anyone who knows the URL can
  list/download/delete files. It needs its own protection on that server.

---

Older notes:
* Analytics removed because GitHub Pages can block analytics initialization.
* index.html opens normally instead of redirecting to login.

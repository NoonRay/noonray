import {
    db, collection, addDoc, getDocs, updateDoc, deleteDoc, doc, serverTimestamp, getDoc, query, where,
    auth, authReady, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut
} from "./firebase.js";

// =====================================================
// SECURITY HELPERS
// =====================================================
// Stop other websites from loading this portal inside a hidden frame (clickjacking).
if (window.top !== window.self) {
    try { window.top.location = window.self.location.href; }
    catch (e) { document.documentElement.style.display = "none"; }
}

// Escape any value before it is placed inside HTML (blocks script injection through
// task titles, remarks, leave reasons, file names, etc.).
function escHTML(v) {
    return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Escape a value used as a '...' text argument inside an onclick="..." attribute.
function jsAttr(v) {
    return escHTML(JSON.stringify(String(v ?? "")).slice(1, -1).replace(/'/g, "\\'"));
}

// =====================================================
// TIME SYNCHRONIZATION (TAMPER-PROOF UI CLOCK)
// =====================================================
let timeOffset = 0;

async function syncUIClock() {
    try {
        const response = await fetch('https://worldtimeapi.org/api/timezone/Asia/Kolkata');
        if (!response.ok) throw new Error("API Limit Reached");
        const data = await response.json();
        
        const realTimeMs = data.unixtime * 1000;
        timeOffset = realTimeMs - Date.now();
        console.log("UI Clock synced via API. Offset:", timeOffset, "ms");
        
    } catch (error) {
        console.log("API failed, falling back to Firebase server sync...");
        try {
            const syncRef = await addDoc(collection(db, "time_sync"), { ping: serverTimestamp() });
            const snap = await getDoc(syncRef);
            if (snap.exists() && snap.data().ping) {
                const serverTimeMs = snap.data().ping.toMillis();
                timeOffset = serverTimeMs - Date.now();
                console.log("UI Clock synced via Firebase. Offset:", timeOffset, "ms");
            }
            deleteDoc(syncRef).catch(e => e); 
        } catch (firebaseErr) {
            console.error("All sync methods failed. UI will use PC clock.", firebaseErr);
        }
    }
}

function getTrueDate() {
    return new Date(Date.now() + timeOffset);
}

// =====================================================
// CENTRALIZED CHENNAI TIME FORMATTERS
// =====================================================

function formatISTDate(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return "Unknown Date";
    return dateObj.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function formatISTTime(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return "-";
    return dateObj.toLocaleTimeString("en-US", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
    });
}

function formatISTLongDate(dateObj) {
    return dateObj.toLocaleDateString("en-US", {
        timeZone: "Asia/Kolkata",
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric"
    });
}

function getLocalDate() {
    return formatISTDate(getTrueDate());
}

// SAFE FIREBASE TIMESTAMP PARSER
function parseFBDate(ts) {
    if (!ts) return null;
    if (typeof ts.toDate === 'function') return ts.toDate();
    if (ts.seconds) return new Date(ts.seconds * 1000);
    const parsed = new Date(ts);
    return isNaN(parsed.getTime()) ? null : parsed;
}

// =====================================================
// COMPANY HOLIDAYS
// =====================================================
// Add a new year's list here every year (format "Name -DD.MM.YYYY").
// Attendance, leave counting, the calendar highlight and the holiday list
// all pick the dates up automatically.
const HOLIDAY_LIST_BY_YEAR = {
    2026: ["New Year         -01.01.2026",
           "Pongal           -15.01.2026",
           "Republic Day     -26.01.2026",
           "Good Friday      -03.04.2026",
           "Tamil New Year   -14.04.2026",
           "Bakrid           -27.05.2026",
           "Independence Day -15.08.2026",
           "Vinayak Chaturthi-14.09.2026",
           "Gandhi Jayanthi  -02.10.2026",
           "Vijaya Dashami   -20.10.2026",
           "Diwali           -09.11.2026",
           "Christmas Day    -25.12.2026"],
    // 2027: same 12 holidays, dates from the Tamil Nadu Government 2027 public holiday list.
    // Bakrid depends on moon sighting - change it if the company announces another date.
    2027: ["New Year         -01.01.2027",
           "Pongal           -15.01.2027",
           "Republic Day     -26.01.2027",
           "Idu'l Fitr       -10.03.2027",
           "Good Friday      -26.03.2027",
           "Tamil New Year   -14.04.2027",
           "May Day          -01.05.2027",
           "Ganesh Chaturthi -04.09.2027",
           "Gandhi Jayanthi  -02.10.2027",
           "Dushsera         -08.10.2027",
           "Diwali           -29.10.2027",
           "Christmas Eve    -24.12.2027"]
};

// "YYYY-MM-DD" -> holiday name, built from every year above
const HOLIDAY_NAMES = {};
Object.values(HOLIDAY_LIST_BY_YEAR).flat().forEach(h => {
    const m = h.match(/^(.*?)\s*-\s*(\d{2})\.(\d{2})\.(\d{4})\s*$/);
    if (m) HOLIDAY_NAMES[`${m[4]}-${m[3]}-${m[2]}`] = m[1].trim();
});
const COMPANY_HOLIDAYS = Object.keys(HOLIDAY_NAMES);

function isWorkingDay(date) {
    if (!date || isNaN(date.getTime())) return false;
    const dateStr = formatISTDate(date);
    
    if (COMPANY_HOLIDAYS.includes(dateStr)) return false; 

    const dayOfWeek = date.getDay(); 
    if (dayOfWeek === 0) return false; 
    if (dayOfWeek === 6) { 
        const dateNum = date.getDate();
        const nthSaturday = Math.ceil(dateNum / 7);
        return nthSaturday % 2 !== 0;
    }
    return true; 
}

// ---------------- LIVE CLOCK ----------------
function updateClockAndDate() {
    const clock = document.getElementById("clock");
    const dateText = document.getElementById("date");
    if (!clock || !dateText) return;

    const now = getTrueDate();
    clock.innerText = formatISTTime(now);
    dateText.innerText = formatISTLongDate(now);
}

// ---------------- CALENDAR ----------------
const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
let calendarView = null; // { year, month } shown on the home-page calendar

function getISTParts() {
    const istDate = new Date(getTrueDate().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
    return { year: istDate.getFullYear(), month: istDate.getMonth(), day: istDate.getDate() };
}

function setupCalendarControls() {
    const monthSel = document.getElementById("calMonthSelect");
    const yearSel = document.getElementById("calYearSelect");
    if (!monthSel || !yearSel || monthSel.options.length) return;
    const today = getISTParts();
    MONTH_NAMES.forEach((name, i) => monthSel.appendChild(new Option(name, i)));
    const years = Object.keys(HOLIDAY_LIST_BY_YEAR).map(Number);
    const fromYear = Math.min(today.year - 1, ...years);
    const toYear = Math.max(today.year + 5, ...years);
    for (let y = fromYear; y <= toYear; y++) yearSel.appendChild(new Option(y, y));
    monthSel.onchange = () => { calendarView.month = Number(monthSel.value); generateCalendar(); };
    yearSel.onchange = () => { calendarView.year = Number(yearSel.value); generateCalendar(); };
    document.getElementById("calPrevBtn")?.addEventListener("click", () => changeCalendarMonth(-1));
    document.getElementById("calNextBtn")?.addEventListener("click", () => changeCalendarMonth(1));
    document.getElementById("calTodayBtn")?.addEventListener("click", () => { calendarView = null; generateCalendar(); });
}

function changeCalendarMonth(step) {
    let m = calendarView.month + step, y = calendarView.year;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    const yearSel = document.getElementById("calYearSelect");
    if (yearSel && !Array.from(yearSel.options).some(o => Number(o.value) === y)) {
        const opt = new Option(y, y);
        if (step < 0) yearSel.insertBefore(opt, yearSel.firstChild); else yearSel.appendChild(opt);
    }
    calendarView = { year: y, month: m };
    generateCalendar();
}

function generateCalendar() {
    const monthYear = document.getElementById("monthYear");
    const calendarDates = document.getElementById("calendarDates");
    if(!monthYear || !calendarDates) return;

    setupCalendarControls();
    const today = getISTParts();
    if (!calendarView) calendarView = { year: today.year, month: today.month };
    const year = calendarView.year;
    const month = calendarView.month;

    monthYear.innerText = `${MONTH_NAMES[month]} ${year}`;
    const monthSel = document.getElementById("calMonthSelect");
    const yearSel = document.getElementById("calYearSelect");
    if (monthSel) monthSel.value = month;
    if (yearSel) yearSel.value = year;

    const firstDay = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();

    calendarDates.innerHTML = "";
    const monthHolidays = [];
    for(let i = 0; i < firstDay; i++){ calendarDates.appendChild(document.createElement("div")); }
    for(let day = 1; day <= totalDays; day++){
        const dayBox = document.createElement("div");
        dayBox.innerText = day;
        const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        if (HOLIDAY_NAMES[key]) {
            dayBox.classList.add("holiday-date");
            dayBox.title = HOLIDAY_NAMES[key];
            monthHolidays.push(`${day} ${MONTH_NAMES[month].slice(0, 3)} - ${HOLIDAY_NAMES[key]}`);
        }
        if(year === today.year && month === today.month && day === today.day) dayBox.classList.add("active-date");
        calendarDates.appendChild(dayBox);
    }

    const note = document.getElementById("calendarHolidayNote");
    if (note) {
        if (monthHolidays.length) note.innerText = "Holidays this month: " + monthHolidays.join("  |  ");
        else if (!HOLIDAY_LIST_BY_YEAR[year]) note.innerText = `Holiday list for ${year} has not been added yet.`;
        else note.innerText = "No company holidays this month.";
    }
}

// ---------------- HOLIDAYS ----------------
function loadHolidays(){
    const holidayList = document.getElementById("holidayList");
    if(!holidayList) return;
    const currentYear = getISTParts().year;
    const holidays = HOLIDAY_LIST_BY_YEAR[currentYear] || [`Holiday list for ${currentYear} has not been added yet`];
    holidayList.innerHTML = "";
    holidays.forEach(h => {
        const li = document.createElement("li");
        li.innerText = h;
        holidayList.appendChild(li);
    });
}

// ---------------- USERS ----------------
// Passwords are NOT stored in this file any more. pwHash is a one-way (PBKDF2) hash of the
// ORIGINAL password. It is only used the first time a person signs in, to create their
// secure Firebase login.
// New employee: add a line here AND in firestore.rules (see README).
const users = [
    { email: "admin", name: "Admin User", role: "admin",
      pwHash: "7a79724e5400e35153f6cbf822a878464b2c403e88e91ea3919f6cc862602f6f" },
    { email: "kaushal", name: "Dr Kaushal Kumar Jha", role: "admin",
      pwHash: "ce875692936c96aae1a17781c74672c23023a2ed8a3b98522273079e2fc15e94" },
    { email: "rima", name: "Rima Kumari Jha", role: "admin",
      pwHash: "0796f8fcf28fd3bacf93d3bf0b161201d6a920ceef5dd24ed23ab8c530e24762" },
    { email: "HP", name: "Hari Prasath S", role: "employee",
      pwHash: "42380ee3535df0bca57ec091e31255176726032d2eaf90085fd35bca9c89d9b9" },
    { email: "lathieswar", name: "CB Lathieswar Reddy", role: "employee",
      pwHash: "fd3db7e05e0daa62f3d69223f191ebc9410aaad75c4aeca9ab18938f9ffb2442" },
    { email: "athivel", name: "Athivel A", role: "employee",
      pwHash: "138708dba48984f6cc0979c690e9817543e41defacc9a82c50a7042331e453b9" },
    { email: "shareef", name: "Ahamad shareef Sheik", role: "employee",
      pwHash: "08ec8499216d69211c672779c7e8490d58ea9a847bd876600cee49589abc14ae" },
    { email: "haris", name: "Haris E", role: "employee",
      pwHash: "ea14b00b90e265a2945dbe63bcc1375ac6e297d4fe715ecb302dfe9e7f322023" },
    { email: "pratik", name: "Pratik Balbudhe ", role: "employee",
      pwHash: "6fab08b6824d2c1550f7dcb551f1ec9cf7ba03db389a907b7e47fce5df8abd0b" },
    { email: "venkat", name: "Tammisetti Venkateswararao", role: "employee", joiningDate: "2026-06-23",
      pwHash: "9827641a107aa2dfa475e970f43cbd71090ab31f4fba9007cded2b96f3861bbd" },
    { email: "karthik", name: "Murali karthik Kuchan", role: "intern",
      pwHash: "73910181eb519002686c45fa0cfd59585f93ddca2d5d1166aa35bc79b988f881" },
    { email: "rushil", name: "Rushil Kumar M", role: "employee",
      pwHash: "998ee756f50aec4d714126c7c92ebfd8f342a8cb1098280c9e31b4d31c422cb5" },
    { email: "aravindhanathan", name: "Aravindhanathan Gurumoorthy", role: "employee",
      pwHash: "3aef00f530cab8af2c190c450ba0254d0f057e872627aac27ae13620c6632a02" },
    { email: "premkumar", name: "Premkumar G", role: "employee",
      pwHash: "4bff2b374e288cbcb117cae4e11920d46ff099c202d4f48b8e376e917b1e3a32" },
    { email: "vigneshwaran", name: "Vigneshwaran K", role: "employee", joiningDate: "2026-06-10",
      pwHash: "050ccef115a28f4bcc6bab399eaa80b18e91574a31a91520f1d36866725afb8d" },
    { email: "sakthi", name: "Sakthi Prasanna S", role: "employee", joiningDate: "2026-06-10",
      pwHash: "922c521e2aad7d2fbeb73d5f34a280d5c10697b0c3ba2635d94a9c3c9cdc5519" },
    { email: "devshree", name: "Devshree Avinash Vengurlekar", role: "intern", joiningDate: "2026-08-03",
      pwHash: "0eac9ad861bb91fb3da4340439dd873f328c9f1639c2a48ea4965a280e0a223c" },
    { email: "noor", name: "Noor Alam", role: "employee", joiningDate: "2026-09-15",
      pwHash: "90abbc7ce97c2e23ac900c6521f06925b09c3af6766b20dbc02dcb41772af229" },
    { email: "madhu", name: "Madhu Bhashini", role: "intern", joiningDate: "2026-11-16",
      pwHash: "a98f022b9b8c3e58cc7008fdbbad860323c2889814b3787ac25622b7994969a5" },
    { email: "panchami", name: "Panchami D N", role: "intern", joiningDate: "2026-12-16",
      pwHash: "" },
    { email: "devoo", name: "Devoo B", role: "intern", joiningDate: "2026-12-16",
      pwHash: "" },
    { email: "abdul", name: "Abdul Rasheed Ahmmed", role: "TL",
      pwHash: "" },
    { email: "santhosh", name: "Santhosh Abraham", role: "TL",
      pwHash: "" },
    { email: "abubakkar", name: "Abubakkar Siddiq M", role: "intern", joiningDate: "2026-12-21",
      pwHash: "" }
];

function populateEmployeeDropdown() {
    const select = document.getElementById("employeeSelect");
    if (!select) return;
    select.innerHTML = "";
    users.forEach(user => {
        if (user.role === "employee" || user.role === "intern") {
            const option = document.createElement("option");
            option.value = user.name;
            option.innerText = user.name;
            select.appendChild(option);
        }
    });
}

function renderAdminEmployees() {
    const table = document.getElementById("adminEmployeesTable");
    if (!table) return;
    table.innerHTML = "";
    users.forEach(user => {
        if(user.role === "employee" || user.role === "intern"){
            table.innerHTML += `
                <tr>
                    <td>
                        <a href="#" style="color:#3b82f6; text-decoration:underline; cursor:pointer;" 
                           onclick="TaskTracker.viewEmployeeDetails('${jsAttr(user.name)}')">${escHTML(user.name)}</a>
                    </td>
                    <td>${escHTML(user.email)}</td>
                    <td><span style="text-transform: capitalize;">${escHTML(user.role)}</span></td>
                </tr>
            `;
        }
    });
}

// ---------------- AUTHENTICATION ----------------
// Set to false once every employee has signed in at least once (see README).
// It stops anyone from creating a login with an old (original) password.
const ALLOW_FIRST_LOGIN_SETUP = true;

const AUTH_EMAIL_DOMAIN = "noonray-db777.firebaseapp.com";
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 60 * 1000;
const AUTH_UNAVAILABLE = ["auth/operation-not-allowed", "auth/configuration-not-found"];
const BAD_CREDENTIALS = ["auth/invalid-credential", "auth/invalid-login-credentials", "auth/user-not-found", "auth/wrong-password", "auth/invalid-email"];

const toAuthEmail = (username) => `${String(username).toLowerCase()}@${AUTH_EMAIL_DOMAIN}`;
const toAuthPassword = (password) => `NoonRay#${password}`;

async function hashPassword(username, password) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: enc.encode("noonray:" + username), iterations: 150000, hash: "SHA-256" }, key, 256);
    return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function publicUser(u) {
    const { pwHash, ...rest } = u;
    return rest;
}

function readSession() {
    try { return JSON.parse(sessionStorage.getItem("loggedInUser")); } catch (e) { return null; }
}

function clearSession() {
    sessionStorage.removeItem("loggedInUser");
    sessionStorage.removeItem("currentAdminView");
    sessionStorage.removeItem("currentEmployeeView");
    sessionStorage.removeItem("currentEmployeeDetailName");
}

function loginLockedFor() {
    try {
        const s = JSON.parse(localStorage.getItem("nrLoginGuard") || "{}");
        return s.until && s.until > Date.now() ? Math.ceil((s.until - Date.now()) / 1000) : 0;
    } catch (e) { return 0; }
}
function recordLoginFailure() {
    try {
        const s = JSON.parse(localStorage.getItem("nrLoginGuard") || "{}");
        const fails = (s.until && s.until <= Date.now() ? 0 : (s.fails || 0)) + 1;
        localStorage.setItem("nrLoginGuard", JSON.stringify(fails >= MAX_FAILED_LOGINS ? { fails: 0, until: Date.now() + LOCKOUT_MS } : { fails }));
    } catch (e) {}
}
function clearLoginFailures() { try { localStorage.removeItem("nrLoginGuard"); } catch (e) {} }

// Checks username + password. Returns "firebase" or "legacy", or throws an Error with a message for the user.
async function authenticate(user, password) {
    const email = toAuthEmail(user.email);
    const fbPassword = toAuthPassword(password);
    try {
        await signInWithEmailAndPassword(auth, email, fbPassword);
        return "firebase";
    } catch (err) {
        const code = err?.code || "";
        if (code === "auth/too-many-requests") throw new Error("Too many attempts. Please wait a few minutes and try again.");
        if (code === "auth/network-request-failed") throw new Error("Network error. Check your internet connection and try again.");

        const originalOk = (await hashPassword(user.email, password)) === user.pwHash;

        // Firebase Authentication not switched on yet -> keep the portal working exactly as before.
        if (AUTH_UNAVAILABLE.includes(code)) {
            if (!originalOk) throw new Error("Invalid Email or Password");
            console.warn("Firebase Authentication (Email/Password) is not enabled yet - using basic login. See README.");
            return "legacy";
        }
        if (!BAD_CREDENTIALS.includes(code)) { console.error(err); throw new Error("Login failed. Please try again."); }

        // First sign-in with the original password: create the secure login account.
        if (!originalOk || !ALLOW_FIRST_LOGIN_SETUP) throw new Error("Invalid Email or Password");
        try {
            await createUserWithEmailAndPassword(auth, email, fbPassword);
            return "firebase";
        } catch (err2) {
            if (AUTH_UNAVAILABLE.includes(err2?.code)) return "legacy";
            if (err2?.code === "auth/admin-restricted-operation") {
                throw new Error("Your secure login has not been set up yet. Please contact the admin.");
            }
            // email-already-in-use => the password was changed, so the original one no longer works
            throw new Error("Invalid Email or Password");
        }
    }
}

const currentPage = window.location.pathname.split("/").pop();

// A TL (team-level) user shares the admin page but may only use Tasks and Drive.
// This hides the other sidebar links; the database rules enforce the same limits.
function applyTLRestrictions() {
    const hide = ["employees", "projects", "calendar", "attendance", "leaves"];
    document.querySelectorAll(".sidebar a").forEach(a => {
        const oc = a.getAttribute("onclick") || "";
        if (hide.some(h => oc.includes("'" + h + "'"))) a.style.display = "none";
    });
    const pay = document.getElementById("payslipNavLink");
    if (pay) pay.style.display = "none";
}

const TaskTracker = {
    switchAdminView(view) {
        sessionStorage.setItem("currentAdminView", view); 
        const views = {
            'tasks': document.getElementById("adminTasksView"),
            'employees': document.getElementById("adminEmployeesView"),
            'projects': document.getElementById("adminProjectsView"),
            'calendar': document.getElementById("adminCalendarView"),
            'employeeDetails': document.getElementById("adminEmployeeDetailsView"),
            'attendance': document.getElementById("adminAttendanceView"),
            'leaves': document.getElementById("adminLeavesView"),
            'drive': document.getElementById("adminDriveView")
        };
        const links = document.querySelectorAll(".sidebar a");

        Object.values(views).forEach(v => { if(v) v.style.display = "none"; });
        links.forEach(l => l.classList.remove("active"));

        if (view === "tasks" && views.tasks) {
            views.tasks.style.display = "block";
            if(links[0]) links[0].classList.add("active");
            populateEmployeeDropdown(); 
            this.renderAdminProjects(); 
            this.renderAdminTasks();    
            this.updateEmployeeAttendanceUI();
        } else if (view === "employees" && views.employees) {
            views.employees.style.display = "block";
            if(links[1]) links[1].classList.add("active");
            renderAdminEmployees();
        } else if (view === "projects" && views.projects) {
            views.projects.style.display = "block";
            if(links[2]) links[2].classList.add("active");
            this.renderAdminProjects();
        } else if (view === "calendar" && views.calendar) {
            views.calendar.style.display = "block";
            if(links[3]) links[3].classList.add("active");
            this.renderFullCalendar();
        } else if (view === "employeeDetails" && views.employeeDetails) {
            views.employeeDetails.style.display = "block";
            if(links[1]) links[1].classList.add("active"); 
        } else if (view === "attendance" && views.attendance) { 
            views.attendance.style.display = "block";
            if(links[4]) links[4].classList.add("active"); 
            this.renderAdminAttendance();
        } else if (view === "leaves" && views.leaves) { 
            views.leaves.style.display = "block";
            if(links[5]) links[5].classList.add("active"); 
            this.renderAdminLeaves();
        } else if (view === "drive" && views.drive) { 
            views.drive.style.display = "block";
            if(links[6]) links[6].classList.add("active"); 
            this.renderDrive();
        }
    },

    async login(){
        const email = document.getElementById("email")?.value.trim();
        const password = document.getElementById("password")?.value.trim();
        const btn = document.querySelector('button[onclick="TaskTracker.login()"]');

        const wait = loginLockedFor();
        if (wait) { alert(`Too many failed attempts. Please try again in ${wait} seconds.`); return; }

        const user = users.find(u => u.email === email);
        if(!user || !password){ recordLoginFailure(); alert("Invalid Email or Password"); return; }

        const originalBtn = btn ? btn.innerHTML : "";
        if (btn) { btn.disabled = true; btn.innerText = "Signing in..."; }
        try {
            const authMode = await authenticate(user, password);
            clearLoginFailures();
            sessionStorage.setItem("loggedInUser", JSON.stringify({ ...publicUser(user), authMode, loginAt: Date.now() }));
            window.location.href = (user.role === "admin" || user.role === "TL") ? "admin.html" : "employee.html";
        } catch (e) {
            recordLoginFailure();
            alert(e.message || "Invalid Email or Password");
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalBtn; }
        }
    },

    checkAuth(){
        if(currentPage === "index.html" || currentPage === "") return true;
        if(currentPage === "login.html") return true;

        const stored = readSession();
        // Re-check the session against the real user list so a role cannot be edited in the browser.
        const user = stored && users.find(u => u.email === stored.email && u.name === stored.name);
        const expired = !stored;
        const firebaseLost = !!stored && stored.authMode === "firebase" &&
            (!auth.currentUser || auth.currentUser.email !== toAuthEmail(stored.email));

        if(!user || expired || firebaseLost){
            clearSession();
            signOut(auth).catch(() => {});
            window.location.replace("login.html"); return false;
        }
        if(currentPage === "admin.html" && user.role !== "admin" && user.role !== "TL"){
            window.location.replace("employee.html"); return false;
        }
        // A TL may only use the Tasks and Drive sections.
        if(currentPage === "admin.html" && user.role === "TL") applyTLRestrictions();
        sessionStorage.setItem("loggedInUser", JSON.stringify({ ...publicUser(user), authMode: stored.authMode, loginAt: stored.loginAt }));

        const username = document.getElementById("username");
        if(username) username.innerText = `${user.name} (${user.role})`;
        return true;
    },

    async logout(){
        clearSession();
        try { await signOut(auth); } catch (e) {}
        window.location.href = "index.html";
    },

    async markAutoLeaveAsPresent(employeeName, dateStr) {
        if(!confirm(`Manually mark ${employeeName} as Present for ${dateStr}?`)) return;
        try {
            await addDoc(collection(db, "attendance"), {
                employee: employeeName,
                dateStr: dateStr,
                status: 'Present',
                checkInServerTime: null,
                checkOutServerTime: null,
                totalTime: 'Manual Override'
            });
            alert("Marked as Present successfully!");
            this.viewEmployeeDetails(employeeName); 
        } catch (error) { 
            console.error(error); 
            alert("Failed to mark as present."); 
        }
    },

    async saveProject() {
        const btn = document.getElementById("submitProjectBtn");
        if(btn) { btn.disabled = true; btn.innerText = "Saving..."; }

        try {
            const name = document.getElementById("projectName").value.trim();
            const description = document.getElementById("projectDescription").value.trim();
            const editId = document.getElementById("editProjectId").value;

            if(!name) { alert("Project name is required!"); if(btn) { btn.disabled = false; btn.innerText = "Save Project"; } return; }

            if(editId) {
                await updateDoc(doc(db, "projects", editId), { name, description, updatedAt: serverTimestamp() });
                alert("Project Updated");
                this.cancelProjectEdit();
            } else {
                await addDoc(collection(db, "projects"), { 
                    name, 
                    description, 
                    createdAt: serverTimestamp() 
                });
                alert("Project Created");
                this.cancelProjectEdit();
            }
            this.renderAdminProjects();
        } catch(e) { 
            console.error(e); 
            alert("Failed to save project."); 
        } finally {
            if(btn) { btn.disabled = false; btn.innerText = "Save Project"; }
        }
    },

    editProject(id, name, desc) {
        document.getElementById("projectFormTitle").innerText = "Edit Project";
        document.getElementById("editProjectId").value = id;
        document.getElementById("projectName").value = name;
        document.getElementById("projectDescription").value = desc;
        document.getElementById("submitProjectBtn").innerText = "Update Project";
        document.getElementById("cancelProjectEditBtn").style.display = "block";
    },

    cancelProjectEdit() {
        document.getElementById("projectFormTitle").innerText = "Create Project";
        document.getElementById("editProjectId").value = "";
        document.getElementById("projectName").value = "";
        document.getElementById("projectDescription").value = "";
        document.getElementById("submitProjectBtn").innerText = "Save Project";
        document.getElementById("cancelProjectEditBtn").style.display = "none";
    },

    async deleteProject(id) {
        if(!confirm("Delete this project? Tasks assigned to it will retain the text name but lose the database link.")) return;
        try {
            await deleteDoc(doc(db, "projects", id));
            this.renderAdminProjects();
        } catch(e) { console.error(e); }
    },

    async renderAdminProjects() {
        const table = document.getElementById("adminProjectTable");
        const select = document.getElementById("projectSelect");
        if(!table && !select) return;

        if(table) table.innerHTML = "";
        if(select) select.innerHTML = '<option value="None">None</option>';

        try {
            const snap = await getDocs(collection(db, "projects"));
            snap.forEach(docSnap => {
                const proj = docSnap.data();
                const id = docSnap.id;
                
                if(table) {
                    const escName = jsAttr(proj.name || "");
                    const escDesc = jsAttr(proj.description || "");
                    table.innerHTML += `
                        <tr>
                            <td><strong>${escHTML(proj.name)}</strong></td>
                            <td>${escHTML(proj.description)}</td>
                            <td>
                                <button class="action-btn edit-btn" onclick="TaskTracker.editProject('${jsAttr(id)}', '${escName}', '${escDesc}')">Edit</button>
                                <button class="action-btn delete-btn" onclick="TaskTracker.deleteProject('${jsAttr(id)}')">Delete</button>
                            </td>
                        </tr>
                    `;
                }

                if(select) {
                    const opt = document.createElement("option");
                    opt.value = proj.name;
                    opt.innerText = proj.name;
                    select.appendChild(opt);
                }
            });
        } catch(e) { 
            console.error(e); 
            alert("Failed to load projects."); 
        }
    },

    async assignTask(){
        const btn = document.getElementById("submitTaskBtn");
        if(btn) { btn.disabled = true; btn.innerText = "Processing..."; }

        try {
            const title = document.getElementById("taskTitle").value.trim();
            const description = document.getElementById("taskDescription").value.trim();
            const employee = document.getElementById("employeeSelect").value;
            const project = document.getElementById("projectSelect").value;
            const startDate = document.getElementById("startDate").value;
            const endDate = document.getElementById("endDate").value;
            const editTaskId = document.getElementById("editTaskId")?.value;

            if(!title || !startDate || !endDate){ 
                alert("Title and Dates are required!"); 
                if(btn) { btn.disabled = false; btn.innerText = "Assign Task"; }
                return; 
            }

            const _creator = JSON.parse(sessionStorage.getItem("loggedInUser"));
            const taskData = { title, description, employee, project, startDate, endDate };

            if (editTaskId) {
                taskData.updatedAt = serverTimestamp();
                await updateDoc(doc(db, "tasks", editTaskId), taskData);
                alert("Task Updated");
                this.cancelEdit();
            } else {
                taskData.status = "Not Started Yet";
                taskData.remarks = "";
                taskData.assignedBy = _creator?.name || "";
                taskData.createdAt = serverTimestamp();
                await addDoc(collection(db,"tasks"), taskData);
                alert("Task Assigned");
                this.clearForm();
            }
            this.renderAdminTasks();
        } catch(error){ 
            console.error(error); 
            alert("Firebase operation failed"); 
        } finally {
            if(btn) { btn.disabled = false; btn.innerText = "Assign Task"; }
        }
    },

    editTask(id, title, description, employee, project, startDate, endDate) {
        this.switchAdminView('tasks');
        document.getElementById("formTitle").innerText = "Edit Task";
        document.getElementById("editTaskId").value = id;
        document.getElementById("taskTitle").value = title;
        document.getElementById("taskDescription").value = description;
        document.getElementById("employeeSelect").value = employee;
        document.getElementById("projectSelect").value = project || "None";
        document.getElementById("startDate").value = startDate || "";
        document.getElementById("endDate").value = endDate || "";
        
        document.getElementById("submitTaskBtn").innerText = "Save Changes";
        document.getElementById("cancelEditBtn").style.display = "block";
        document.querySelector(".task-form").scrollIntoView({ behavior: 'smooth' });
    },

    cancelEdit() {
        document.getElementById("formTitle").innerText = "Create & Assign Task";
        document.getElementById("submitTaskBtn").innerText = "Assign Task";
        document.getElementById("cancelEditBtn").style.display = "none";
        this.clearForm();
    },

    clearForm() {
        document.getElementById("editTaskId").value = "";
        document.getElementById("taskTitle").value = "";
        document.getElementById("taskDescription").value = "";
        document.getElementById("projectSelect").value = "None";
        document.getElementById("startDate").value = "";
        document.getElementById("endDate").value = "";
    },

    async deleteTask(id) {
        if(!confirm("Are you sure you want to delete this task?")) return;
        try {
            await deleteDoc(doc(db, "tasks", id));
            this.renderAdminTasks();
        } catch(error) { console.error(error); }
    },

    async renderAdminTasks(){
        const table = document.getElementById("adminTaskTable");
        if(!table) return;
        table.innerHTML = "<tr><td colspan='7' style='text-align:center; padding: 20px; color: white;'>Loading tasks...</td></tr>";

        try {
            const snapshot = await getDocs(collection(db,"tasks"));
            let taskList = [];
            snapshot.forEach(docSnap => {
                taskList.push({ id: docSnap.id, ...docSnap.data() });
            });

            const _viewer = JSON.parse(sessionStorage.getItem("loggedInUser"));
            if (_viewer && _viewer.role === "TL") {
                taskList = taskList.filter(t => t.assignedBy === _viewer.name);
            }

            const tasksByProject = {};
            taskList.forEach(task => {
                const projName = task.project && task.project !== "None" ? task.project : "General / Unassigned Tasks";
                if (!tasksByProject[projName]) {
                    tasksByProject[projName] = [];
                }
                tasksByProject[projName].push(task);
            });

            table.innerHTML = ""; 

            if (Object.keys(tasksByProject).length === 0) {
                table.innerHTML = "<tr><td colspan='7' style='text-align:center; padding: 20px; color: #e2e8f0;'>No tasks assigned yet.</td></tr>";
                return;
            }

            for (const [project, tasks] of Object.entries(tasksByProject)) {
                
                tasks.sort((a, b) => {
                    const statusWeight = { "Not Started Yet": 1, "Work In Progress": 2, "Work Done": 3 };
                    return (statusWeight[a.status] || 99) - (statusWeight[b.status] || 99);
                });

                table.innerHTML += `
                    <tr style="background-color: #334155; border-top: 3px solid #475569; border-bottom: 2px solid #1e293b;">
                        <td colspan="7" style="padding: 12px 15px; font-size: 16px; font-weight: bold; color: #ffffff; text-align: left;">
                            📁 ${escHTML(project)}  
                            <span style="font-size: 12px; font-weight: normal; color: #ffffff; margin-left: 10px; background: #475569; padding: 4px 10px; border-radius: 12px;">
                                ${tasks.length} Task${tasks.length > 1 ? 's' : ''}
                            </span>
                        </td>
                    </tr>
                `;

                tasks.forEach((task)=>{
                    const taskId = task.id;
                    const escTitle = jsAttr((task.title || "").replace(/(\r\n|\n|\r)/gm, " "));
                    const escDesc = jsAttr((task.description || "").replace(/(\r\n|\n|\r)/gm, " "));
                    const escEmp = jsAttr(task.employee || "");
                    const escProj = jsAttr(task.project || "None");

                    let statusBadge = "";
                    if (task.status === "Work Done") {
                        statusBadge = `<span style="background:#10b981; color:white; padding:4px 8px; border-radius:6px; font-size:12px; font-weight:bold;">${escHTML(task.status)}</span>`;
                    } else if (task.status === "Work In Progress") {
                        statusBadge = `<span style="background:#f59e0b; color:white; padding:4px 8px; border-radius:6px; font-size:12px; font-weight:bold;">${escHTML(task.status)}</span>`;
                    } else {
                        statusBadge = `<span style="background:#64748b; color:white; padding:4px 8px; border-radius:6px; font-size:12px; font-weight:bold;">${escHTML(task.status)}</span>`;
                    }

                    table.innerHTML += `
                    <tr>
                        <td style="font-weight: 500; color: #ffffff; padding-left: 20px;">${escHTML(task.title)}</td>
                        <td style="color: #e2e8f0; font-size: 13px;">${escHTML(task.project || '-')}</td>
                        <td style="font-weight: bold; color: #60a5fa;">${escHTML(task.employee)}</td>
                        <td style="font-size: 12px; color: #e2e8f0;">S: ${escHTML(task.startDate || 'N/A')}<br>E: ${escHTML(task.endDate || 'N/A')}</td>
                        <td>${statusBadge}</td>
                        <td style="font-size: 13px; color: #e2e8f0; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escHTML(task.remarks || '')}">
                            ${task.remarks ? escHTML(task.remarks) : '<em style="color:#94a3b8;">None</em>'}
                        </td>
                        <td>
                            <button class="action-btn edit-btn" style="padding: 6px 12px; margin-right: 4px;" onclick="TaskTracker.editTask('${jsAttr(taskId)}', '${escTitle}', '${escDesc}', '${escEmp}', '${escProj}', '${jsAttr(task.startDate)}', '${jsAttr(task.endDate)}')">Edit</button>
                            <button class="action-btn delete-btn" style="padding: 6px 12px;" onclick="TaskTracker.deleteTask('${jsAttr(taskId)}')">Delete</button>
                        </td>
                    </tr>`;
                });
            }
        } catch(error){ 
            console.error(error); 
            table.innerHTML = "<tr><td colspan='7' style='text-align:center; color:#ef4444;'>Failed to load tasks. Check console.</td></tr>";
        }
    },

    async renderEmployeeTasks(){
        const table = document.getElementById("employeeTaskTable");
        if(!table) return;
        table.innerHTML = "";

        const currentUser = JSON.parse(sessionStorage.getItem("loggedInUser")); 
        if(!currentUser) return;

        try {
            const q = query(collection(db, "tasks"), where("employee", "==", currentUser.name));
            const snapshot = await getDocs(q);
            
            let myTasks = [];
            snapshot.forEach((taskDoc)=>{
                const task = taskDoc.data();
                task.id = taskDoc.id; 
                myTasks.push(task); 
            });

            myTasks.sort((a, b) => {
                let dA = new Date(a.startDate || 0).getTime();
                let dB = new Date(b.startDate || 0).getTime();
                if (isNaN(dA)) dA = 0;
                if (isNaN(dB)) dB = 0;
                return dB - dA; 
            });

            myTasks.forEach((task)=>{
                table.innerHTML += `
                <tr>
                    <td><strong>${escHTML(task.project || 'None')}</strong></td>
                    <td>${escHTML(task.title)}</td>
                    <td>${escHTML(task.description)}</td>
                    <td>${escHTML(task.startDate || 'N/A')}</td>
                    <td>${escHTML(task.endDate || 'N/A')}</td>
                    <td>
                        <select class="status-select" id="status-${escHTML(task.id)}">
                            <option ${task.status === "Not Started Yet" ? "selected" : ""}>Not Started Yet</option>
                            <option ${task.status === "Work In Progress" ? "selected" : ""}>Work In Progress</option>
                            <option ${task.status === "Work Done" ? "selected" : ""}>Work Done</option>
                        </select>
                    </td>
                    <td>
                        <textarea 
                            class="remark-box" 
                            id="remark-${escHTML(task.id)}"  
                            oninput="this.style.height = ''; this.style.height = this.scrollHeight + 'px'">${escHTML(task.remarks || "")}
                        </textarea>
                    </td>
                   <td><button id="saveBtn-${escHTML(task.id)}" class="save-btn" onclick="TaskTracker.updateTask('${jsAttr(task.id)}')">Save</button></td>
                </tr>`;
            });
            
            if(myTasks.length === 0) {
                table.innerHTML = "<tr><td colspan='8' style='text-align:center;'>No tasks assigned.</td></tr>";
            }
        } catch(error){ 
            console.error(error); 
            table.innerHTML = "<tr><td colspan='8' style='text-align:center; color:#ef4444;'>Error loading tasks.</td></tr>";
        }
    },

    async updateTask(id){
        const btn = document.getElementById(`saveBtn-${id}`);
        if (btn) {
            btn.disabled = true;
            btn.innerText = "Saving...";
            btn.style.opacity = "0.6";
        }

        try{
            const status = document.getElementById(`status-${id}`).value;
            const remarks = document.getElementById(`remark-${id}`).value;
            await updateDoc(doc(db,"tasks",id),{ status, remarks, updatedAt: serverTimestamp() });
            alert("Task Updated Successfully");
            this.renderEmployeeTasks();
        } catch(error){ 
            console.error(error); 
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerText = "Save";
                btn.style.opacity = "1";
            }
        }
    },

    async viewEmployeeDetails(employeeName) {
        sessionStorage.setItem("currentEmployeeDetailName", employeeName); 
        this.switchAdminView('employeeDetails');
        document.getElementById("reportEmployeeName").innerText = employeeName;
        
        const typeSelect = document.getElementById("reportTypeSelect");
        if(typeSelect) typeSelect.value = "tasks";
        this.toggleEmployeeReportView(); 
        
        const taskTable = document.getElementById("reportTaskTable");
        const attendanceTable = document.getElementById("reportAttendanceTable");
        const leavesTable = document.getElementById("reportLeavesTable"); 
        if (taskTable) taskTable.innerHTML = "<tr><td colspan='6' style='text-align:center; color:black;'>Loading...</td></tr>";
        if (attendanceTable) attendanceTable.innerHTML = "<tr><td colspan='5' style='text-align:center; color:black;'>Loading...</td></tr>";
        if (leavesTable) leavesTable.innerHTML = "<tr><td colspan='7' style='text-align:center; color:black;'>Loading...</td></tr>"; 

        try {
            const leavesQ = query(collection(db, "leaves"), where("employee", "==", employeeName));
            const leaveSnap = await getDocs(leavesQ);
            let totalLeaveDays = 0;
            let employeeLeavesForTable = []; 
            
            leaveSnap.forEach(docSnap => {
                const l = docSnap.data();
                employeeLeavesForTable.push(l); 
                
                if (l.status === 'Approved') {
                    let currentDate = new Date(l.fromDate + 'T00:00:00');
                    const endDate = new Date(l.toDate + 'T00:00:00');
                    
                    if (!isNaN(currentDate.getTime()) && !isNaN(endDate.getTime())) {
                        while(currentDate <= endDate) {
                            if (isWorkingDay(currentDate)) {
                                totalLeaveDays += (l.dayType === 'Full') ? 1 : 0.5;
                            }
                            currentDate.setDate(currentDate.getDate() + 1);
                        }
                    }
                }
            });

            const attQ = query(collection(db, "attendance"), where("employee", "==", employeeName));
            const attSnap = await getDocs(attQ);
            let existingRecords = [];
            let earliestDate = new Date(); 
            
            attSnap.forEach(docSnap => {
                const att = docSnap.data();
                existingRecords.push(att);
                const dStr = att.dateStr || att.date;
                if (dStr) {
                    const d = new Date(dStr + 'T00:00:00');
                    if (!isNaN(d.getTime()) && d < earliestDate) earliestDate = d;
                }
            });
            
            const attMap = {};
            existingRecords.forEach(att => {
                const displayDate = att.dateStr || att.date;
                if (displayDate) attMap[displayDate] = att;
            });

            let allRecords = [];
            
            const cutoffDate = new Date(2026, 5, 15);
            cutoffDate.setHours(0,0,0,0);

            let startMs = Math.min(earliestDate.getTime(), cutoffDate.getTime());
            if (isNaN(startMs)) startMs = cutoffDate.getTime(); 
            
            const employeeData = users.find(u => u.name === employeeName);
            if (employeeData && employeeData.joiningDate) {
                const joinDateMs = new Date(employeeData.joiningDate + 'T00:00:00').getTime();
                if (!isNaN(joinDateMs) && startMs < joinDateMs) {
                    startMs = joinDateMs;
                }
            }
            
            let loopDate = new Date(startMs);
            loopDate.setHours(0, 0, 0, 0);

            const todayStr = getLocalDate();
            const endDate = new Date(todayStr + 'T00:00:00');

            while (loopDate <= endDate) {
                if (isWorkingDay(loopDate)) {
                    const dateString = formatISTDate(loopDate);
                    
                    if (loopDate >= cutoffDate) {
                        if (attMap[dateString]) {
                            allRecords.push(attMap[dateString]);
                        } else {
                            allRecords.push({
                                dateStr: dateString,
                                status: 'Leave', 
                                isAutoFill: true 
                            });
                            
                            employeeLeavesForTable.push({
                                leaveType: 'Unmarked Absent',
                                dayType: 'Full',
                                fromDate: dateString,
                                toDate: dateString,
                                status: 'Auto-Marked',
                                reason: 'No Check-In on Working Day'
                            });
                            totalLeaveDays += 1;
                        }
                    } else {
                        if (attMap[dateString] && (attMap[dateString].status === 'Leave' || attMap[dateString].status === 'Half-Day Leave')) {
                            allRecords.push(attMap[dateString]);
                        }
                    }
                }
                loopDate.setDate(loopDate.getDate() + 1);
            }

            employeeLeavesForTable.sort((a, b) => {
                let dA = new Date(a.fromDate || 0).getTime();
                let dB = new Date(b.fromDate || 0).getTime();
                if(isNaN(dA)) dA = 0;
                if(isNaN(dB)) dB = 0;
                return dB - dA;
            });
            
            if (leavesTable) leavesTable.innerHTML = "";
            employeeLeavesForTable.forEach(l => {
                let statusColor = "black";
                if(l.status === 'Approved') statusColor = "#10b981"; 
                if(l.status === 'Rejected') statusColor = "#ef4444"; 
                if(l.status === 'Pending') statusColor = "#eab308";
                if(l.status === 'Auto-Marked') statusColor = "#ef4444"; 
                
                if (leavesTable) {
                    leavesTable.innerHTML += `
                        <tr>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(l.leaveType || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(l.dayType || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(l.fromDate || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(l.toDate || '-')}</td>
                            <td style="color: ${statusColor}; border-bottom: 1px solid #e2e8f0;"><strong>${escHTML(l.status || '-')}</strong></td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(l.reason || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">
                                ${l.status === 'Auto-Marked' ? `<button class="action-btn" style="background:#10b981; padding: 4px 8px; font-size: 11px;" onclick="TaskTracker.markAutoLeaveAsPresent('${jsAttr(employeeName)}', '${jsAttr(l.fromDate)}')"><i class="fa-solid fa-check"></i> Mark Present</button>` : '-'}
                            </td>
                        </tr>
                    `;
                }
            });
            if(employeeLeavesForTable.length === 0 && leavesTable) {
                leavesTable.innerHTML = "<tr><td colspan='7' style='text-align:center; color: black;'>No leaves requested.</td></tr>";
            }

            const reportDateElem = document.getElementById("reportDate");
            if (reportDateElem) {
                reportDateElem.innerText = `${new Date().toLocaleDateString()} | Total Leaves Taken: ${totalLeaveDays} Days`;
            }

            allRecords.sort((a, b) => {
                let dA = new Date((a.dateStr || a.date) + 'T00:00:00').getTime();
                let dB = new Date((b.dateStr || b.date) + 'T00:00:00').getTime();
                if(isNaN(dA)) dA = 0;
                if(isNaN(dB)) dB = 0;
                return dB - dA;
            });

            if(attendanceTable) attendanceTable.innerHTML = "";
            allRecords.forEach(att => {
                let statusColor = att.status === 'Present' ? 'color: #10b981;' : 'color: #ef4444;';
                if(att.status === 'Half-Day Leave') statusColor = 'color: #f59e0b;';
                const displayDate = att.dateStr || att.date || 'Unknown Date';
                
                let checkInText = '-';
                let checkOutText = '-';
                let totalTimeText = '-';

                if (!att.isAutoFill) {
                    if (att.checkInServerTime) {
                        const ciDate = parseFBDate(att.checkInServerTime);
                        if (ciDate) {
                            checkInText = formatISTTime(ciDate);
                            
                            if (att.checkOutServerTime) {
                                const coDate = parseFBDate(att.checkOutServerTime);
                                if (coDate) {
                                    checkOutText = formatISTTime(coDate);
                                    
                                    const diffMs = coDate.getTime() - ciDate.getTime();
                                    const hours = Math.floor(diffMs / (1000 * 60 * 60));
                                    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
                                    totalTimeText = `${hours}h ${minutes}m`;
                                }
                            }
                        }
                    } else {
                        checkInText = att.checkInTime || att.checkIn || '-'; 
                        checkOutText = att.checkOutTime || att.checkOut || '-';
                        totalTimeText = att.totalTime || att.totalHours || '-';
                    }
                }

                if(attendanceTable) { 
                    attendanceTable.innerHTML += `
                        <tr>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(displayDate)}</td>
                            <td style="border-bottom: 1px solid #e2e8f0; ${statusColor}"><strong>${escHTML(att.status)}</strong></td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(checkInText)}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(checkOutText)}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;"><strong>${escHTML(totalTimeText)}</strong></td>
                        </tr>
                    `;
                }
            });
            
            if(allRecords.length === 0 && attendanceTable) {
                attendanceTable.innerHTML = "<tr><td colspan='5' style='text-align:center; color: black;'>No attendance records found.</td></tr>";
            }

            const taskQ = query(collection(db, "tasks"), where("employee", "==", employeeName));
            const taskSnap = await getDocs(taskQ);
            let employeeTasks = [];
            
            taskSnap.forEach(docSnap => {
                const task = docSnap.data();
                employeeTasks.push(task);
            });

            employeeTasks.sort((a, b) => {
                let dA = new Date(a.startDate || 0).getTime();
                let dB = new Date(b.startDate || 0).getTime();
                if(isNaN(dA)) dA = 0;
                if(isNaN(dB)) dB = 0;
                return dB - dA; 
            });

            if(taskTable) taskTable.innerHTML = "";
            employeeTasks.forEach(task => {
                if(taskTable) {
                    taskTable.innerHTML += `
                        <tr>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(task.project || 'None')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(task.title)}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(task.startDate || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(task.endDate || '-')}</td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;"><strong>${escHTML(task.status)}</strong></td>
                            <td style="color: black; border-bottom: 1px solid #e2e8f0;">${escHTML(task.remarks || '-')}</td>
                        </tr>
                    `;
                }
            });
            
            if(employeeTasks.length === 0 && taskTable) {
                taskTable.innerHTML = "<tr><td colspan='6' style='text-align:center; color: black;'>No tasks assigned.</td></tr>";
            }

        } catch(e) { 
            console.error("View Employee Error:", e);
            alert("Error loading employee data. Check console."); 
        }
    },

    downloadPDF() {
        if (typeof html2pdf === 'undefined') {
            alert("The PDF generator library is still loading or failed to load. Please check your internet connection.");
            return;
        }

        const element = document.getElementById('pdfReportArea');
        const empNameElem = document.getElementById("reportEmployeeName");
        if(!element || !empNameElem) return;
        
        const empName = empNameElem.innerText;
        const opt = {
            margin:       0.5,
            filename:     `${empName.replace(/\s+/g, '_')}_Task_Report.pdf`,
            image:        { type: 'jpeg', quality: 0.98 },
            html2canvas:  { scale: 2 },
            jsPDF:        { unit: 'in', format: 'letter', orientation: 'landscape' },
            pagebreak:    { mode: ['css', 'legacy'], avoid: 'tr' }
        };
        html2pdf().set(opt).from(element).save();
    },

    async updateEmployeeAttendanceUI() {
        const user = JSON.parse(sessionStorage.getItem("loggedInUser"));
        if (!user) return;
        const msgElement = document.getElementById("attendanceStatusMsg");
        if (!msgElement) return;

        const todayStr = getLocalDate();
        const todayObj = new Date(todayStr + 'T00:00:00');
        
        const checkInBtns = document.querySelectorAll(`button[onclick*="'CheckIn'"]`);
        const checkOutBtns = document.querySelectorAll(`button[onclick*="'CheckOut'"]`);

        if (!isWorkingDay(todayObj)) {
            msgElement.innerHTML = `Status: <strong>Holiday / Non-Working Day</strong> 🎉`;
            msgElement.style.color = '#eab308';
            checkInBtns.forEach(btn => { btn.disabled = true; btn.style.opacity = "0.3"; btn.style.cursor = "not-allowed"; });
            checkOutBtns.forEach(btn => { btn.disabled = true; btn.style.opacity = "0.3"; btn.style.cursor = "not-allowed"; });
            return; 
        } else {
            checkInBtns.forEach(btn => { btn.disabled = false; btn.style.opacity = "1"; btn.style.cursor = "pointer"; });
            checkOutBtns.forEach(btn => { btn.disabled = false; btn.style.opacity = "1"; btn.style.cursor = "pointer"; });
        }

        try {
            const q = query(
                collection(db, "attendance"), 
                where("employee", "==", user.name),
                where("dateStr", "==", todayStr)
            );
            const snapshot = await getDocs(q);
            let todayRecord = null;
            
            snapshot.forEach(docSnap => {
                const data = docSnap.data();
                if (data.employee === user.name && data.dateStr === todayStr) {
                    todayRecord = data;
                }
            });

            if (!todayRecord) {
                msgElement.innerHTML = `Status: Not marked for today.`;
                msgElement.style.color = '#cbd5e1';
                return;
            }

            let statusHtml = `<span style="color: ${todayRecord.status === 'Present' ? '#10b981' : '#eab308'}; font-weight: bold;">Status: ${escHTML(todayRecord.status)}</span><br><br>`;
            
            if (todayRecord.checkInServerTime) {
                const ciDate = parseFBDate(todayRecord.checkInServerTime);
                if (ciDate) {
                    statusHtml += `<strong>Check In:</strong> <span style="color: white;">${formatISTTime(ciDate)}</span><br>`;
                    
                    if (todayRecord.checkOutServerTime) {
                        const coDate = parseFBDate(todayRecord.checkOutServerTime);
                        if (coDate) {
                            statusHtml += `<strong>Check Out:</strong> <span style="color: white;">${formatISTTime(coDate)}</span><br>`;
                            
                            const diffMs = coDate.getTime() - ciDate.getTime();
                            const hours = Math.floor(diffMs / (1000 * 60 * 60));
                            const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
                            statusHtml += `<br><strong style="color: #60a5fa;">Total Hours: ${hours}h ${minutes}m</strong>`;
                        }
                    } else {
                        statusHtml += `<strong>Check Out:</strong> <span style="94a3b8;">Not checked out yet</span>`;
                    }
                }
            } else {
                statusHtml += `<strong>Check In:</strong> <span style="color: white;">${escHTML(todayRecord.checkInTime || todayRecord.checkIn || '-')}</span><br>`;
                statusHtml += `<strong>Check Out:</strong> <span style="color: white;">${escHTML(todayRecord.checkOutTime || todayRecord.checkOut || '-')}</span><br>`;
                statusHtml += `<br><strong style="color: #60a5fa;">Total Hours: ${escHTML(todayRecord.totalTime || todayRecord.totalHours || '-')}</strong>`;
            }

            msgElement.innerHTML = statusHtml;
            msgElement.style.lineHeight = "1.6";

        } catch (error) {
            console.error(error);
        }
    },

    async handleAttendance(action) {
        const user = JSON.parse(sessionStorage.getItem("loggedInUser")); 
        if (!user) return;

        const buttons = document.querySelectorAll(`button[onclick*="handleAttendance"]`);
        buttons.forEach(btn => { btn.disabled = true; btn.style.opacity = "0.5"; });

        const todayStr = getLocalDate(); 
        const todayObj = new Date(todayStr + 'T00:00:00');

        if (!isWorkingDay(todayObj)) {
            alert("Today is a Holiday or Weekend! Attendance is disabled.");
            buttons.forEach(btn => { btn.disabled = false; btn.style.opacity = "1"; });
            return;
        }
        
        try {
            const q = query(
                collection(db, "attendance"), 
                where("employee", "==", user.name),
                where("dateStr", "==", todayStr)
            );
            const snapshot = await getDocs(q);
            let existingDocId = null;
            let existingData = null;

            if (!snapshot.empty) {
                existingDocId = snapshot.docs[0].id;
                existingData = snapshot.docs[0].data();
            }

            if (action === 'CheckIn') {
                if (existingDocId) {
                    alert("You have already checked in or marked leave for today."); 
                    return;
                }
                await addDoc(collection(db, "attendance"), {
                    employee: user.name, 
                    dateStr: todayStr, 
                    status: 'Present',
                    checkInServerTime: serverTimestamp(),
                    checkOutServerTime: null
                });
                alert("Checked in successfully! (Time recorded by server)");
                this.updateEmployeeAttendanceUI();
            } 
            else if (action === 'CheckOut') {
                if (!existingDocId) {
                    alert("You need to Check In first!"); return;
                }
                if (existingData.status === 'Leave' || existingData.status === 'Half-Day Leave') {
                    if(existingData.status === 'Leave') {
                        alert("You are marked on leave today."); return;
                    }
                }
                if (existingData.checkOutServerTime) {
                    alert("You have already checked out for today."); return;
                }

                await updateDoc(doc(db, "attendance", existingDocId), {
                    checkOutServerTime: serverTimestamp()
                });

                alert(`Checked out successfully! (Time recorded by server)`);
                this.updateEmployeeAttendanceUI();
            } 
        } catch (error) {
            console.error(error); alert("Operation failed. Check connection.");
        } finally {
            buttons.forEach(btn => { btn.disabled = false; btn.style.opacity = "1"; });
        }
    },

    async renderAdminAttendance() {
        const table = document.getElementById("adminAttendanceTable");
        const filterDateInput = document.getElementById("attendanceFilterDate");
        if (!table || !filterDateInput) return;

        table.innerHTML = "";
        if (!filterDateInput.value) filterDateInput.value = getLocalDate();
        const filterDate = filterDateInput.value;

        const selectedDateObj = new Date(filterDate + 'T00:00:00');
        if (!isWorkingDay(selectedDateObj)) {
            table.innerHTML = `<tr><td colspan='6' style='text-align:center; color:#ef4444;'>${escHTML(filterDate)} is a Non-Working Day (Sunday or Even Saturday). No attendance required.</td></tr>`;
            return;
        }

        try {
            const snapshot = await getDocs(collection(db, "attendance"));
            let hasRecords = false;

            snapshot.forEach(docSnap => {
                const record = docSnap.data();
                const rawDate = record.dateStr || record.date;
                
                if (!rawDate) return; 

                let formattedRecordDate = '';
                try {
                    formattedRecordDate = formatISTDate(new Date(rawDate + 'T00:00:00'));
                } catch(e) {
                    formattedRecordDate = rawDate; 
                }

                if (rawDate === filterDate || formattedRecordDate === filterDate) {
                    hasRecords = true;
                    const statusColor = record.status === 'Present' ? '#10b981' : '#ef4444';
                    
                    let checkInText = '-';
                    let checkOutText = '-';
                    let totalTimeText = '-';

                    if (record.checkInServerTime) {
                        const ciDate = parseFBDate(record.checkInServerTime);
                        if (ciDate) {
                            checkInText = formatISTTime(ciDate);
                            
                            if (record.checkOutServerTime) {
                                const coDate = parseFBDate(record.checkOutServerTime);
                                if (coDate) {
                                    checkOutText = formatISTTime(coDate);
                                    
                                    const diffMs = coDate.getTime() - ciDate.getTime();
                                    const hours = Math.floor(diffMs / (1000 * 60 * 60));
                                    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
                                    totalTimeText = `${hours}h ${minutes}m`;
                                }
                            }
                        }
                    } else {
                        checkInText = record.checkInTime || record.checkIn || '-'; 
                        checkOutText = record.checkOutTime || record.checkOut || '-';
                        totalTimeText = record.totalTime || record.totalHours || '-';
                    }

                    table.innerHTML += `
                        <tr>
                            <td><strong>${escHTML(record.employee)}</strong></td>
                            <td>${escHTML(formattedRecordDate)}</td>
                            <td><span style="background: ${statusColor}; color: white; padding: 4px 8px; border-radius: 4px; font-size: 12px;">${escHTML(record.status)}</span></td>
                            <td>${escHTML(checkInText)}</td>
                            <td>${escHTML(checkOutText)}</td>
                            <td><strong>${escHTML(totalTimeText)}</strong></td>
                        </tr>
                    `;
                }
            });
            if (!hasRecords) table.innerHTML = `<tr><td colspan='6' style='text-align:center; color:#94a3b8;'>No attendance logged for ${escHTML(filterDate)}.</td></tr>`;
        } catch (error) { console.error(error); }
    },

    toggleEmployeeReportView() {
        const reportTypeElem = document.getElementById("reportTypeSelect");
        if(!reportTypeElem) return;
        const reportType = reportTypeElem.value;
        const titleType = document.getElementById("reportTitleType");
        const taskWrapper = document.getElementById("reportTaskTableWrapper");
        const attWrapper = document.getElementById("reportAttendanceTableWrapper");
        const leavesWrapper = document.getElementById("reportLeavesTableWrapper");

        if (taskWrapper) taskWrapper.style.display = "none";
        if (attWrapper) attWrapper.style.display = "none";
        if (leavesWrapper) leavesWrapper.style.display = "none";

        if (reportType === 'tasks') {
            if(titleType) titleType.innerText = "Task";
            if(taskWrapper) taskWrapper.style.display = "table";
        } else if (reportType === 'attendance') {
            if(titleType) titleType.innerText = "Attendance";
            if(attWrapper) attWrapper.style.display = "table";
        } else if (reportType === 'leaves') {
            if(titleType) titleType.innerText = "Leaves";
            if(leavesWrapper) leavesWrapper.style.display = "table";
        }
    },

    async renderFullCalendar() {
        const calendarGrid = document.getElementById("mainCalendarGrid");
        if (!calendarGrid) return;
        calendarGrid.innerHTML = "";
        
        const now = getTrueDate();
        const istString = now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
        const istDate = new Date(istString);
        
        const year = istDate.getFullYear();
        const month = istDate.getMonth();
        const today = istDate.getDate();
        
        const totalDays = new Date(year, month + 1, 0).getDate();

        for (let day = 1; day <= totalDays; day++) {
            const dayDiv = document.createElement("div");
            dayDiv.innerText = day;
            dayDiv.className = "calendar-day";
            
            if (day === today) {
                dayDiv.style.background = "#2563eb";
                dayDiv.style.color = "white";
                dayDiv.style.fontWeight = "bold";
                dayDiv.style.borderRadius = "4px";
            }
            
            dayDiv.onclick = () => this.showTasksForDate(day);
            calendarGrid.appendChild(dayDiv);
        }
        
        this.showTasksForDate(today);
    },

    async showTasksForDate(day) {
        const table = document.getElementById("calendarTaskTable");
        const titleElement = document.getElementById("selectedDateTasksTitle");
        if(!table || !titleElement) return;
        
        const now = getTrueDate();
        const istString = now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
        const istDate = new Date(istString);
        const year = istDate.getFullYear();
        const month = String(istDate.getMonth() + 1).padStart(2, '0');
        const formattedDate = `${year}-${month}-${String(day).padStart(2, '0')}`;
        
        titleElement.innerText = `Tasks for ${formattedDate}`;
        table.innerHTML = "<tr><td colspan='3' style='text-align:center;'>Loading tasks...</td></tr>";

        try {
            const q = query(collection(db, "tasks"), where("startDate", "==", formattedDate));
            const snapshot = await getDocs(q);
            table.innerHTML = ""; 
            let hasTasks = false;

            snapshot.forEach(doc => {
                hasTasks = true;
                const task = doc.data();
                table.innerHTML += `
                <tr>
                    <td>${escHTML(task.title)}</td>
                    <td>${escHTML(task.employee)}</td>
                    <td><span style="background:#1e293b; padding:4px 8px; border-radius:4px; font-size:12px;">${escHTML(task.status)}</span></td>
                </tr>`;
            });

            if (!hasTasks) {
                table.innerHTML = `<tr><td colspan='3' style='text-align:center; color:#94a3b8;'>No tasks assigned for this date.</td></tr>`;
            }

        } catch (error) {
            console.error("Firebase Error: ", error);
            table.innerHTML = "<tr><td colspan='3' style='text-align:center; color:#ef4444;'>Error loading tasks. Check console.</td></tr>";
        }
     },

    switchEmployeeView(view) {
        sessionStorage.setItem("currentEmployeeView", view);
        const dashboard = document.getElementById("employeeDashboardView");
        const leaveForm = document.getElementById("employeeLeaveFormView");
        const driveView = document.getElementById("employeeDriveView"); 
        const links = document.querySelectorAll(".sidebar a");

        if(dashboard) dashboard.style.display = "none";
        if(leaveForm) leaveForm.style.display = "none";
        if(driveView) driveView.style.display = "none"; 
        links.forEach(l => l.classList.remove("active"));

        if (view === 'leaveForm' && leaveForm) {
            leaveForm.style.display = "block";
            if(links[2]) links[2].classList.add("active"); 
            this.renderEmployeeLeaves(); 
        } else if (view === 'drive' && driveView) { 
            driveView.style.display = "block";
            if(links[3]) links[3].classList.add("active");
            this.renderDrive();
        } else if (dashboard) {
            dashboard.style.display = "block";
            if(links[0]) links[0].classList.add("active");
            this.renderEmployeeTasks();
            this.updateEmployeeAttendanceUI();
        }
    },

    toggleLeaveForm() {
        const formContainer = document.getElementById("leaveFormContainer");
        if(!formContainer) return;
        if (formContainer.style.display === "none") {
            formContainer.style.display = "block";
        } else {
            formContainer.style.display = "none";
        }
    },

   async renderEmployeeLeaves() {
        try {
            const table = document.getElementById("employeeLeavesTable");
            const totalLeavesElem = document.getElementById("employeeTotalLeaves");
            if (!table) return;
            table.innerHTML = "<tr><td colspan='6' style='text-align:center;'>Loading leaves...</td></tr>";

            const user = JSON.parse(sessionStorage.getItem("loggedInUser"));
            if (!user) return;

            const qLeaves = query(collection(db, "leaves"), where("employee", "==", user.name));
            const snapshot = await getDocs(qLeaves);
            let leaves = [];
            let totalLeaveDays = 0;

            snapshot.forEach(docSnap => {
                const data = docSnap.data();
                leaves.push(data);
                if (data.status === 'Approved') {
                    let currentDate = new Date(data.fromDate + 'T00:00:00');
                    const endDate = new Date(data.toDate + 'T00:00:00');
                    if (!isNaN(currentDate.getTime()) && !isNaN(endDate.getTime())) {
                        while(currentDate <= endDate) {
                            if (isWorkingDay(currentDate)) {
                                totalLeaveDays += (data.dayType === 'Full') ? 1 : 0.5;
                            }
                            currentDate.setDate(currentDate.getDate() + 1);
                        }
                    }
                }
            });

            const qAtt = query(collection(db, "attendance"), where("employee", "==", user.name));
            const attSnap = await getDocs(qAtt);
            let existingRecords = [];
            let earliestDate = new Date(); 
            
            attSnap.forEach(docSnap => {
                const att = docSnap.data();
                existingRecords.push(att);
                const dStr = att.dateStr || att.date;
                if (dStr) {
                    const d = new Date(dStr + 'T00:00:00');
                    if (!isNaN(d.getTime()) && d < earliestDate) earliestDate = d;
                }
            });
            
            const attMap = {};
            existingRecords.forEach(att => {
                const displayDate = att.dateStr || att.date;
                if (displayDate) attMap[displayDate] = att;
            });

            const cutoffDate = new Date(2026, 5, 15);
            cutoffDate.setHours(0, 0, 0, 0);

            let startMs = Math.min(earliestDate.getTime(), cutoffDate.getTime());
            if(isNaN(startMs)) startMs = cutoffDate.getTime();

            const employeeData = users.find(u => u.name === user.name);
            if (employeeData && employeeData.joiningDate) {
                const joinDateMs = new Date(employeeData.joiningDate + 'T00:00:00').getTime();
                if (!isNaN(joinDateMs) && startMs < joinDateMs) {
                    startMs = joinDateMs;
                }
            }

            let loopDate = new Date(startMs);
            loopDate.setHours(0, 0, 0, 0);

            const todayStr = getLocalDate();
            const endDate = new Date(todayStr + 'T00:00:00');

            while (loopDate <= endDate) {
                if (isWorkingDay(loopDate)) {
                    const dateString = formatISTDate(loopDate);
                    
                    if (loopDate >= cutoffDate) {
                        if (!attMap[dateString]) {
                            leaves.push({
                                leaveType: 'Unmarked Absent',
                                dayType: 'Full',
                                fromDate: dateString,
                                toDate: dateString,
                                status: 'Auto-Marked',
                                reason: 'No Check-In on Working Day'
                            });
                            totalLeaveDays += 1;
                        }
                    }
                }
                loopDate.setDate(loopDate.getDate() + 1);
            }

            if (totalLeavesElem) {
                totalLeavesElem.innerText = `Total Leaves Taken: ${totalLeaveDays} Days`;
            }

            leaves.sort((a, b) => {
                let dA = new Date(a.fromDate || 0).getTime();
                let dB = new Date(b.fromDate || 0).getTime();
                if(isNaN(dA)) dA = 0;
                if(isNaN(dB)) dB = 0;
                return dB - dA;
            });

            table.innerHTML = "";
            leaves.forEach(data => {
                let statusColor = "white";
                if(data.status === 'Approved') statusColor = "#10b981"; 
                if(data.status === 'Rejected') statusColor = "#ef4444"; 
                if(data.status === 'Pending') statusColor = "#eab308";  
                if(data.status === 'Auto-Marked') statusColor = "#ef4444"; 

                table.innerHTML += `
                    <tr>
                        <td>${escHTML(data.leaveType || '-')}</td>
                        <td>${escHTML(data.dayType || '-')}</td>
                        <td>${escHTML(data.fromDate || '-')}</td>
                        <td>${escHTML(data.toDate || '-')}</td>
                        <td>${escHTML(data.reason || '-')}</td>
                        <td><strong style="color: ${statusColor};">${escHTML(data.status || '-')}</strong></td>
                    </tr>
                `;
            });
            
            if (leaves.length === 0) {
                table.innerHTML = "<tr><td colspan='6' style='text-align:center; color: #94a3b8;'>No leave requests found.</td></tr>";
            }
        } catch (error) {
            console.error("Error in renderEmployeeLeaves:", error);
            const table = document.getElementById("employeeLeavesTable");
            if(table) table.innerHTML = "<tr><td colspan='6' style='text-align:center; color:#ef4444;'>Error loading leaves.</td></tr>";
        }
    },

    async applyLeave() {
        const user = JSON.parse(sessionStorage.getItem("loggedInUser")); 
        if (!user) return;

        const submitBtn = document.querySelector('button[onclick="TaskTracker.applyLeave()"]');
        if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = "Submitting..."; }

        const leaveTypeElem = document.querySelector('input[name="leaveType"]:checked');
        const dayTypeElem = document.querySelector('input[name="dayType"]:checked');
        if(!leaveTypeElem || !dayTypeElem) return;
        
        const leaveType = leaveTypeElem.value;
        const dayType = dayTypeElem.value;
        const fromDate = document.getElementById("leaveFromDate").value;
        const toDate = document.getElementById("leaveToDate").value;
        const reason = document.getElementById("leaveReason").value.trim();

        if (!fromDate || !toDate || !reason) {
            alert("Please select dates and provide a reason.");
            if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = "Submit Leave"; }
            return;
        }

        try {
            await addDoc(collection(db, "leaves"), {
                employee: user.name,
                leaveType,
                dayType,
                fromDate,
                toDate,
                reason,
                status: 'Pending',
                appliedAtServerTime: serverTimestamp() 
            });
            alert("Leave application submitted!");
            
            document.getElementById("leaveReason").value = "";
            document.getElementById("leaveFromDate").value = "";
            document.getElementById("leaveToDate").value = "";
            
            this.toggleLeaveForm();
            this.renderEmployeeLeaves(); 
            
        } catch (error) {
            console.error(error);
            alert("Failed to submit leave application.");
        } finally {
            if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = "Submit Leave"; }
        }
    },

    async updateLeaveBadge() {
        const badge = document.getElementById("leaveBadge");
        if (!badge) return;
        
        try {
            const q = query(collection(db, "leaves"), where("status", "==", "Pending"));
            const snapshot = await getDocs(q);
            
            if (snapshot.size > 0) {
                badge.innerText = snapshot.size;
                badge.style.display = "inline-block";
            } else {
                badge.style.display = "none";
            }
        } catch (error) { console.error(error); }
    },

    async renderAdminLeaves() {
        const table = document.getElementById("adminLeavesTable");
        if (!table) return;
        table.innerHTML = "";

        try {
            const snapshot = await getDocs(collection(db, "leaves"));
            let allLeaves = [];
            
            snapshot.forEach(docSnap => {
                allLeaves.push({ id: docSnap.id, ...docSnap.data() });
            });

            allLeaves.sort((a, b) => new Date(b.fromDate) - new Date(a.fromDate));

            allLeaves.forEach(data => {
                const id = data.id;
                const escEmp = jsAttr(data.employee || "");  
                
                table.innerHTML += `
                    <tr>
                        <td><strong>${escHTML(data.employee)}</strong></td>
                        <td>${escHTML(data.leaveType)}</td>
                        <td>${escHTML(data.dayType)}</td>
                        <td>${escHTML(data.fromDate)}</td>
                        <td>${escHTML(data.toDate)}</td>
                        <td>${escHTML(data.reason)}</td>
                        <td><strong>${escHTML(data.status)}</strong></td>
                        <td>
                            ${data.status === 'Pending' ? `
                            <button class="action-btn" style="background:#10b981;" onclick="TaskTracker.approveLeave('${jsAttr(id)}', '${escEmp}', '${jsAttr(data.fromDate)}', '${jsAttr(data.toDate)}', '${jsAttr(data.dayType)}')">Approve</button>
                            <button class="action-btn delete-btn" onclick="TaskTracker.rejectLeave('${jsAttr(id)}')">Reject</button>
                            ` : '-'}
                        </td>
                    </tr>
                `;
            });
            
            this.updateLeaveBadge(); 
            
        } catch (error) { console.error(error); }
    },

    async approveLeave(leaveId, employeeName, fromDate, toDate, dayType) {
        if(!confirm(`Approve leave for ${employeeName}?`)) return;
        
        try {
            await updateDoc(doc(db, "leaves", leaveId), { status: 'Approved' });
            
            if (dayType === 'Full' || dayType.includes('Half')) {
                let currentDate = new Date(fromDate + 'T00:00:00');
                const endDate = new Date(toDate + 'T00:00:00');
                
                while (currentDate <= endDate) {
                    if (isWorkingDay(currentDate)) {
                        const dateString = formatISTDate(currentDate);
                        
                        await addDoc(collection(db, "attendance"), {
                            employee: employeeName,
                            dateStr: dateString,
                            status: dayType === 'Full' ? 'Leave' : 'Half-Day Leave',
                            checkInServerTime: null,
                            checkOutServerTime: null
                        });
                    }
                    
                    currentDate.setDate(currentDate.getDate() + 1);
                }
            }
            
            alert("Leave Approved!");
            this.renderAdminLeaves();
        } catch (error) { 
            console.error(error); 
            alert("Failed to approve leave."); 
        }
    },

    async rejectLeave(leaveId) {
        if(!confirm("Are you sure you want to reject this leave?")) return;
        try {
            await updateDoc(doc(db, "leaves", leaveId), { status: 'Rejected' });
            this.renderAdminLeaves();
        } catch (error) { console.error(error); }
    },

    // --- FIREBASE-BACKED COMPANY DRIVE LOGIC ---
    currentDriveFolderName: null,

    toggleCreateFolderForm() {
        const form = document.getElementById('createFolderForm');
        if (!form) return;
        
        if (form.style.display === 'none' || !form.style.display) {
            form.style.display = 'block';
            const viewers = document.getElementById('folderViewers');
            const uploaders = document.getElementById('folderUploaders');
            
            const employeeList = [
                { name: "Hari Prasath S", role: "employee" },
                { name: "CB Lathieswar Reddy", role: "employee" },
                { name: "Athivel A", role: "employee" },
                { name: "Ahamad shareef Sheik", role: "employee" },
                { name: "Haris E", role: "employee" },
                { name: "Pratik Balbudhe ", role: "employee" },
                { name: "Tammisetti Venkateswararao", role: "employee" },
                { name: "Murali karthik Kuchan", role: "intern" },
                { name: "Rushil Kumar M", role: "employee" },
                { name: "Aravindhanathan Gurumoorthy", role: "employee" },
                { name: "Premkumar G", role: "employee" },
                { name: "Vigneshwaran K", role: "employee" },
                { name: "Sakthi Prasanna S", role: "employee" },
                { name: "Devshree Avinash Vengurlekar", role: "intern" },
                { name: "Noor Alam", role: "employee"},
                { name: "Madhu Bhashini", role: "intern"},
                { name: "Panchami D N", role: "intern"},
                { name: "Devoo B", role: "intern"},
                { name: "Abubakkar Siddiq M", role: "intern"}
            ];

            let html = '<label style="color:white; cursor:pointer; display:block; margin-bottom:5px;"><input type="checkbox" value="All" checked> All Employees</label>';
            
            employeeList.forEach(u => {
                if (u.role && u.role !== 'admin') {
                    html += `<label style="color:white; cursor:pointer; display:block; margin-bottom:5px;"><input type="checkbox" value="${escHTML(u.name)}"> ${escHTML(u.name)}</label>`;
                }
            });
            
            if (viewers) viewers.innerHTML = html;
            if (uploaders) uploaders.innerHTML = html;
        } else {
            form.style.display = 'none';
        }
    },

    async saveDriveFolder() {
        const name = document.getElementById('newFolderName').value.trim();
        if (!name) return alert('Folder name required.');
        if (name.includes('/') || name.includes('\\')) return alert('Invalid characters in folder name.');

        const viewers = Array.from(document.querySelectorAll('#folderViewers input:checked')).map(cb => cb.value);
        const uploaders = Array.from(document.querySelectorAll('#folderUploaders input:checked')).map(cb => cb.value);
        const user = JSON.parse(sessionStorage.getItem("loggedInUser"));

        const btn = document.querySelector('button[onclick="TaskTracker.saveDriveFolder()"]');
        if (btn) { btn.disabled = true; btn.innerText = "Saving..."; }

        try {
            const response = await fetch('https://drive.co-doc.in/create-folder', {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ name })
            });
            
            if (!response.ok) {
                throw new Error("Server responded with status: " + response.status);
            }

            await addDoc(collection(db, "drive_folders"), {
                name, viewers, uploaders,
                createdBy: user.name,
                createdAt: serverTimestamp()
            });

            alert("Folder Created Successfully!");
            document.getElementById('newFolderName').value = '';
            this.toggleCreateFolderForm();
            this.renderDrive();
        } catch (e) {
            console.error("Drive Folder Creation Error:", e);
            alert("Failed to create folder: " + e.message);
        } finally {
            if (btn) { btn.disabled = false; btn.innerText = "Save Folder"; }
        }
    },

    async renderDrive() {
        const user = JSON.parse(sessionStorage.getItem("loggedInUser"));
        const foldersList = document.getElementById("driveFoldersList");
        const filesContainer = document.getElementById("driveFilesContainer");
        const createBtn = document.getElementById("createFolderBtn");
        
        if(!foldersList || !filesContainer) return;

        filesContainer.style.display = "none";
        foldersList.style.display = "grid";
        if ((user.role === "admin" || user.role === "TL") && createBtn) createBtn.style.display = "block";

        foldersList.innerHTML = "<p style='grid-column: 1/-1; color: white;'>Loading folders...</p>";

        try {
            const snap = await getDocs(collection(db, "drive_folders"));
            foldersList.innerHTML = "";
            let hasFolders = false;

            snap.forEach(docSnap => {
                const folder = docSnap.data();
                const docId = docSnap.id;

                const vw = folder.viewers || [];
                const up = folder.uploaders || [];
                let canView, canUpload, canDelete;
                if (user.role === "admin") {
                    canView = true; canUpload = true; canDelete = true;
                } else if (user.role === "TL") {
                    // A TL sees and manages only the folders they created.
                    canView = folder.createdBy === user.name;
                    canUpload = folder.createdBy === user.name;
                    canDelete = folder.createdBy === user.name;
                } else {
                    canView = vw.includes("All") || vw.includes(user.name);
                    canUpload = up.includes("All") || up.includes(user.name);
                    canDelete = false;
                }

                if (canView) {
                    hasFolders = true;
                    let adminControls = canDelete ? `
                        <div style="margin-top: 15px; display:flex; gap:5px; justify-content:center;">
                            <button class="action-btn delete-btn" onclick="event.stopPropagation(); TaskTracker.deleteDriveFolder('${jsAttr(docId)}', '${jsAttr(folder.name)}')">Delete</button>
                        </div>
                    ` : '';

                    foldersList.innerHTML += `
                        <div class="card" style="cursor:pointer; text-align:center; padding: 25px 15px; border: 1px solid rgba(255,255,255,0.05); transition: 0.2s; background: rgba(0,0,0,0.2);" 
                             onmouseover="this.style.background='rgba(59, 130, 246, 0.1)'" onmouseout="this.style.background='rgba(0,0,0,0.2)'"
                             onclick="TaskTracker.openDriveFolder('${jsAttr(folder.name)}', ${canUpload})">
                            <i class="fa-solid fa-folder-closed" style="font-size: 50px; color: #8b5cf6; margin-bottom: 15px;"></i>
                            <h4 style="color: white; margin-bottom: 10px; font-size: 16px;">${escHTML(folder.name)}</h4>
                            <span style="font-size:11px; background: ${canUpload ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)'}; color: ${canUpload ? '#34d399' : '#f87171'}; padding: 4px 8px; border-radius: 6px; font-weight: bold;">
                                ${canUpload ? '<i class="fa-solid fa-upload"></i> Can Upload' : '<i class="fa-solid fa-eye"></i> View Only'}
                            </span>
                            ${adminControls}
                        </div>
                    `;
                }
            });

            if (!hasFolders) foldersList.innerHTML = "<p style='grid-column: 1/-1; color:#94a3b8;'>No folders have been shared with you.</p>";
        } catch (e) { 
            foldersList.innerHTML = "<p style='grid-column: 1/-1; color:#ef4444;'>Failed to load folders.</p>";
        }
    },

    async deleteDriveFolder(docId, folderName) {
        if(!confirm(`WARNING: Completely delete "${folderName}" and all contents?`)) return;
        try {
            await deleteDoc(doc(db, "drive_folders", docId));
            await fetch(`https://drive.co-doc.in/delete-folder/${encodeURIComponent(folderName)}`, { 
                method: 'DELETE'
            });
            alert("Folder deleted.");
            this.renderDrive();
        } catch (e) { console.error(e); }
    },

    async createSubFolder() {
        const subFolderName = prompt("Enter new sub-folder name:");
        if (!subFolderName) return;

        try {
            await fetch('https://drive.co-doc.in/create-subfolder', {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ folderName: this.currentDriveFolderName, subFolderName })
            });
            this.openDriveFolder(this.currentDriveFolderName, true);
        } catch (e) { alert("Failed to create subfolder."); }
    },

    goBackFolder() {
        const parts = this.currentDriveFolderName.split('/');
        if (parts.length > 1) {
            parts.pop();
            const canUpload = document.getElementById("folderUploadSection").style.display === "flex";
            this.openDriveFolder(parts.join('/'), canUpload);
        } else {
            this.renderDrive();
        }
    },

    async openDriveFolder(folderName, canUpload) {
        this.currentDriveFolderName = folderName;
        document.getElementById("driveFoldersList").style.display = "none";
        document.getElementById("driveFilesContainer").style.display = "block";
        document.getElementById("currentFolderName").innerText = folderName;
        
        const backBtn = document.getElementById("driveBackButton");
        if(backBtn) backBtn.onclick = () => this.goBackFolder();

        document.getElementById("folderUploadSection").style.display = canUpload ? "flex" : "none";

        const filesList = document.getElementById("driveFilesList");
        filesList.innerHTML = "<tr><td colspan='2' style='text-align:center;'>Loading files...</td></tr>";

        try {
            const res = await fetch(`https://drive.co-doc.in/files/${encodeURIComponent(folderName)}`);
            const filesRaw = await res.json();
            const files = Array.isArray(filesRaw) ? filesRaw.filter(f => typeof f === "string") : [];
            
            filesList.innerHTML = "";
            if (files.length === 0) {
                filesList.innerHTML = "<tr><td colspan='2' style='text-align:center; color:#94a3b8;'>This folder is empty.</td></tr>";
                return;
            }

            files.forEach(file => {
                const isFolder = file.endsWith('/');
                const displayName = isFolder ? file.slice(0, -1) : file;
                const icon = isFolder ? 'fa-folder' : 'fa-file-lines';
                
                const relativeSubPath = folderName ? `${folderName}/${displayName}` : displayName;

                let actionsHTML = isFolder 
                    ? `
                        <button class="action-btn" style="background:#f59e0b; padding: 6px 12px; margin-right: 5px;" onclick="TaskTracker.openDriveFolder('${jsAttr(relativeSubPath)}', ${canUpload})"><i class="fa-solid fa-folder-open"></i> Open</button>
                        <a href="https://drive.co-doc.in/download?folder=${encodeURIComponent(folderName)}&file=${encodeURIComponent(displayName)}" class="action-btn" style="background:#3b82f6; text-decoration:none; display:inline-block; padding: 6px 12px;">Download Zip</a>
                      `
                    : `
                        <a href="https://drive.co-doc.in/view?folder=${encodeURIComponent(folderName)}&file=${encodeURIComponent(file)}" target="_blank" rel="noopener noreferrer" class="action-btn" style="background:#eab308; text-decoration:none; display:inline-block; padding: 6px 12px; margin-right: 5px;">View</a>
                        <a href="https://drive.co-doc.in/download?folder=${encodeURIComponent(folderName)}&file=${encodeURIComponent(file)}" class="action-btn" style="background:#3b82f6; text-decoration:none; display:inline-block; padding: 6px 12px;">Download</a>
                      `;

                filesList.innerHTML += `
                    <tr>
                        <td ${isFolder ? `style="cursor:pointer; color:#f59e0b;" onclick="TaskTracker.openDriveFolder('${jsAttr(relativeSubPath)}',${canUpload})"` : ''}>
                            <i class="fa-solid ${icon}" style="color:${isFolder ? '#f59e0b' : '#94a3b8'}; margin-right:8px;"></i> 
                            <strong style="${!isFolder ? 'color:#e2e8f0;' : ''}">${escHTML(displayName)}</strong>
                        </td>
                        <td>${actionsHTML}</td>
                    </tr>
                `;
            });
        } catch (e) { 
            filesList.innerHTML = "<tr><td colspan='2' style='text-align:center; color:#ef4444;'>Error loading files.</td></tr>";
        }
    },

    async uploadToCurrentFolder(type) {
        const inputId = type === 'folder' ? 'driveFolderInput' : 'driveFileInput';
        const fileInput = document.getElementById(inputId);
        if (!fileInput || fileInput.files.length === 0) return alert(`Please select a ${type} to upload.`);
        
        const uploadBtn = event.currentTarget;
        const originalText = uploadBtn.innerHTML;
        uploadBtn.disabled = true;

        const CHUNK_SIZE = 20 * 1024 * 1024; // 20 MB chunks

        try {
            for (let i = 0; i < fileInput.files.length; i++) {
                let file = fileInput.files[i];
                let relativePath = file.webkitRelativePath || file.name;
                let totalChunks = Math.ceil(file.size / CHUNK_SIZE);

                uploadBtn.innerHTML = `<i class='fa-solid fa-spinner fa-spin'></i> Uploading ${escHTML(file.name)}...`;

                for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
                    let start = chunkIndex * CHUNK_SIZE;
                    let end = Math.min(start + CHUNK_SIZE, file.size);
                    let chunk = file.slice(start, end);

                    let response = await fetch(`https://drive.co-doc.in/upload-chunk`, {
                        method: 'POST',
                        headers: {
                            'fileName': relativePath.replace(/\//g, '@@@'),
                            'folderName': this.currentDriveFolderName || '',
                            'chunkIndex': chunkIndex,
                            'totalChunks': totalChunks
                        },
                        body: chunk
                    });

                    if (!response.ok) throw new Error(`Upload failed at chunk ${chunkIndex}`);
                }
            }

            alert('Uploaded successfully!');
            fileInput.value = "";
            this.openDriveFolder(this.currentDriveFolderName, true);
        } catch (e) {
            console.error(e);
            alert('Upload failed.');
        } finally {
            uploadBtn.innerHTML = originalText;
            uploadBtn.disabled = false;
        }
    }
};

window.TaskTracker = TaskTracker;

// --- FIRECRACKER EFFECT ---
function triggerFirecrackers() {
    const container = document.getElementById("firecracker-container");
    if (!container) return;

    let mouseX = window.innerWidth / 2;
    let mouseY = window.innerHeight / 2;

    document.addEventListener("mousemove", (e) => {
        mouseX = e.clientX;
        mouseY = e.clientY;
    });

    setInterval(() => {
        const boom = document.createElement("div");
        boom.className = "firecracker";
        const offsetX = (Math.random() - 0.5) * 80; 
        const offsetY = (Math.random() - 0.5) * 80;
        boom.style.left = (mouseX + offsetX) + "px";
        boom.style.top = (mouseY + offsetY) + "px";
        container.appendChild(boom);
        setTimeout(() => boom.remove(), 1000);
    }, 400); 
}

window.onload = async () => {
    updateClockAndDate();
    setInterval(updateClockAndDate, 1000);
    generateCalendar();
    loadHolidays();
    populateEmployeeDropdown();
    
    if (currentPage === "index.html" || currentPage === "") {
        triggerFirecrackers();
    }
    
    await authReady;
    if (!TaskTracker.checkAuth()) return;

    syncUIClock().then(() => {
        console.log("Clock sync complete");
    }).catch(err => {
        console.warn("Clock sync failed, using local time:", err);
    });

    if (currentPage === "admin.html") {
        const _who = JSON.parse(sessionStorage.getItem("loggedInUser"));
        const isTLUser = _who && _who.role === "TL";
        if (isTLUser) applyTLRestrictions();

        let savedView = sessionStorage.getItem("currentAdminView") || "tasks";
        // A TL is limited to Tasks and Drive, whatever view was last open.
        if (isTLUser && savedView !== "tasks" && savedView !== "drive") savedView = "tasks";

        if (!isTLUser && savedView === "employeeDetails") {
            const savedEmpName = sessionStorage.getItem("currentEmployeeDetailName");
            if (savedEmpName) TaskTracker.viewEmployeeDetails(savedEmpName);
            else TaskTracker.switchAdminView('employees');
        } else {
            TaskTracker.switchAdminView(savedView);
        }
        if (!isTLUser) TaskTracker.updateLeaveBadge();
    } else if (currentPage === "employee.html") {
        const savedView = sessionStorage.getItem("currentEmployeeView") || "dashboard";
        TaskTracker.switchEmployeeView(savedView);
    }
};

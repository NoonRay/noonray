import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
getFirestore,
collection,
addDoc,
getDocs,
getDoc,
updateDoc,
deleteDoc, // Added here
doc,
serverTimestamp,
query,
where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Secure login (Firebase Authentication)
import {
initializeAuth,
browserSessionPersistence,
onAuthStateChanged,
signInWithEmailAndPassword,
createUserWithEmailAndPassword,
signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// NOTE: this web config is public by design (every Firebase website exposes it).
// The data is protected by Firebase Authentication + the Firestore Security Rules
// in firestore.rules - see README.md.
const firebaseConfig = {
apiKey: "AIzaSyDKle4Lj-r0AVCybAsA0fInlOhoneolbYk",
authDomain: "noonray-db777.firebaseapp.com",
projectId: "noonray-db777",
storageBucket: "noonray-db777.firebasestorage.app",
messagingSenderId: "275520776179",
appId: "1:275520776179:web:9ab0d7769cd708455cd486",
measurementId: "G-9HG7T5ZMVT"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// Login lasts only for this browser tab (same as the portal's own session).
const auth = initializeAuth(app, { persistence: browserSessionPersistence });

// Resolves once Firebase has restored any existing login for this tab.
const authReady = new Promise(resolve => {
    const stop = onAuthStateChanged(auth, user => { stop(); resolve(user); }, () => resolve(null));
});

export {
db,
collection,
addDoc,
getDocs,
getDoc,
updateDoc,
deleteDoc, // Exported here
doc,
serverTimestamp,
query,
where,
auth,
authReady,
signInWithEmailAndPassword,
createUserWithEmailAndPassword,
signOut
};

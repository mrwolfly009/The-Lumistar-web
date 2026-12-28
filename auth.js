// --- Lumistar Authentication System v2.2 (Fixed & Hardened) ---

// SHA-256 hashes of the secret codes (not the codes themselves)
const ADMIN_CODE_HASH  = "2ee7303086048e3f035f97b34fd29e6e4a748adb6b6607d985999833f8d03154";
const JUNIOR_CODE_HASH = "2963c5ba8e60b40901c22813a15aad490758fdee22c3e5b10583a9cf68be7486";

// Can Admin delete any journalist's news? (true / false)
const ADMIN_CAN_DELETE_ALL = true;

// ---------- Helpers ----------
async function sha256(text) {
    const data = new TextEncoder().encode(String(text));
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
        .map(b => b.toString(16).padStart(2, '0')).join('');
}

function makeSalt() {
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Firebase keys cannot contain . # $ [ ] /
function makeKey(name) {
    return String(name || '').replace(/[.#$\[\]\/]/g, '_');
}

function getDbInstance() {
    if (typeof db !== 'undefined' && db) return db;
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length) {
        return firebase.database();
    }
    return null;
}

async function syncAuthUidRole(userData, nameKey) {
    try {
        if (typeof firebase === 'undefined' || !firebase.auth) return;
        const auth = firebase.auth();
        let user = auth.currentUser;

        if (!user && typeof auth.signInAnonymously === 'function') {
            const cred = await auth.signInAnonymously();
            user = cred && cred.user;
        }

        const database = getDbInstance();
        if (user && user.uid && database) {
            const role = userData.role === 'journalist' ? 'journalist' : 'viewer';
            const journalistRole = role === 'journalist'
                ? (userData.journalistRole === 'admin' ? 'admin' : 'junior')
                : '';

            await database.ref('users/' + user.uid).update({
                name: userData.name || nameKey,
                profileKey: nameKey,
                role: role,
                journalistRole: journalistRole,
                updatedAt: Date.now()
            });

            try { localStorage.setItem('lumiAuthUid', user.uid); } catch (e) {}
        }
    } catch (e) {
        console.warn('UID role sync skipped:', e && e.message);
    }
}

// ---------- Main login / register ----------
async function handleAuth(type) {
    if (!window.crypto || !window.crypto.subtle) {
        alert("Ei browser-e secure login kaj korbe na. Link ta https:// diye kholo.");
        return;
    }

    const database = getDbInstance();
    if (!database) {
        alert("Firebase Database initialize hoyni!");
        return;
    }

    const nameInput = document.getElementById('uName');
    const passInput = document.getElementById('uPass');
    const secretCodeInput = document.getElementById('uSecretCode');
    const jRadio = document.getElementById('jRadio');

    if (!nameInput) return;

    const rawName = nameInput.value.trim();
    const key = makeKey(rawName);
    const pass = passInput ? passInput.value.trim() : "";
    const code = secretCodeInput ? secretCodeInput.value.trim() : "";
    const isJournalist = !!(jRadio && jRadio.checked);

    if (!rawName || !key) {
        alert("Oi! Name toh likho agey.");
        return;
    }

    if (!pass) {
        alert("Password dewa mandatory! Password likho.");
        return;
    }

    try {
        if (type === 'register') {
            await registerUser(database, key, rawName, pass, code, isJournalist);
        } else if (type === 'login') {
            await loginUser(database, key, rawName, pass, isJournalist);
        }
    } catch (err) {
        console.error("Auth Error:", err);
        alert("Database Error! Rules ba connection check koro.");
    }
}

// ---------- Registration ----------
async function registerUser(database, key, rawName, pass, code, isJournalist) {
    if (pass.length < 6) {
        alert("Password kompokkhe 6 okkhor hote hobe.");
        return;
    }

    const newUser = {
        name: rawName,
        role: 'viewer',
        journalistRole: '',
        joinedAt: Date.now()
    };

    if (isJournalist) {
        if (!code) {
            alert("Journalist hishabe register korte secret code dao.");
            return;
        }
        const codeHash = await sha256(code);
        if (codeHash === ADMIN_CODE_HASH) {
            newUser.journalistRole = 'admin';
        } else if (codeHash === JUNIOR_CODE_HASH) {
            newUser.journalistRole = 'junior';
        } else {
            alert("❌ Vul Secret Journalist Code! Apni journalist hishabe register korte parben na.");
            return;
        }
        newUser.role = 'journalist';
    }

    newUser.salt = makeSalt();
    newUser.passwordHash = await sha256(newUser.salt + ':' + pass);

    const result = await database.ref('users/' + key).transaction(current => {
        return current === null ? newUser : undefined;
    });

    if (result.committed) {
        await syncAuthUidRole(newUser, key);
        alert("Registration Successful! Ebar LOGIN-e click koro.");
    } else {
        alert("Eii nam-e agei account ache! Onno nam use koro ba login koro.");
    }
}

// ---------- Login ----------
async function loginUser(database, key, rawName, pass, isJournalist) {
    const snapshot = await database.ref('users/' + key).once('value');
    const userData = snapshot.val();

    if (!userData) {
        alert("User khunje paoa jayni! Agey Register koro.");
        return;
    }

    const expectedRole = isJournalist ? 'journalist' : 'viewer';
    if (userData.role !== expectedRole) {
        alert("Password ba Role vul hoyeche!");
        return;
    }

    let ok = false;

    if (userData.passwordHash && userData.salt) {
        ok = (await sha256(userData.salt + ':' + pass)) === userData.passwordHash;
    } else if (userData.password !== undefined && userData.password !== null) {
        ok = (String(userData.password) === pass);
        if (ok) {
            const salt = makeSalt();
            await database.ref('users/' + key).update({
                salt: salt,
                passwordHash: await sha256(salt + ':' + pass),
                password: null
            });
            userData.salt = salt;
        }
    }

    if (!ok) {
        alert("Password ba Role vul hoyeche!");
        return;
    }

    const normalizedJournalistRole = userData.role === 'journalist'
        ? (userData.journalistRole === 'admin' ? 'admin' : 'junior')
        : '';

    try {
        localStorage.setItem('currentUser', userData.name || rawName);
        localStorage.setItem('currentUserKey', key);
        localStorage.setItem('userRole', userData.role);
        if (userData.role === 'journalist') {
            localStorage.setItem('journalistRole', normalizedJournalistRole);
        } else {
            localStorage.removeItem('journalistRole');
        }
    } catch (e) {
        alert("Browser storage kaj korche na. Private mode bondho kore abar chesta koro.");
        return;
    }

    await syncAuthUidRole(Object.assign({}, userData, { journalistRole: normalizedJournalistRole }), key);
    window.location.replace(userData.role === 'journalist' ? "journalist.html" : "viewer.html");
}

// ---------- Session helpers ----------
function getSession() {
    try {
        return {
            user: localStorage.getItem('currentUser'),
            key: localStorage.getItem('currentUserKey'),
            role: localStorage.getItem('userRole'),
            journalistRole: localStorage.getItem('journalistRole'),
            uid: localStorage.getItem('lumiAuthUid')
        };
    } catch (e) {
        return { user: null, key: null, role: null, journalistRole: null, uid: null };
    }
}

function requireLogin(allowedRoles) {
    const s = getSession();
    const roleOk = !allowedRoles || allowedRoles.includes(s.role);
    if (!s.user || !s.role || !roleOk) {
        window.location.replace("index.html");
        return false;
    }
    return true;
}

function isAdmin() {
    const s = getSession();
    return s.role === 'journalist' && s.journalistRole === 'admin';
}

function isJunior() {
    const s = getSession();
    return s.role === 'journalist' && s.journalistRole !== 'admin';
}

function canDeleteNews(authorKey) {
    const s = getSession();
    if (s.role !== 'journalist') return false;
    if (ADMIN_CAN_DELETE_ALL && s.journalistRole === 'admin') return true;
    if (!authorKey) return false;
    return authorKey === s.key || (s.uid && authorKey === s.uid);
}

// ---------- Logout ----------
function logout() {
    if (confirm("Are you sure?")) {
        try {
            localStorage.removeItem('currentUser');
            localStorage.removeItem('currentUserKey');
            localStorage.removeItem('userRole');
            localStorage.removeItem('journalistRole');
            localStorage.removeItem('lumiAuthUid');
            if (typeof firebase !== 'undefined' && firebase.auth && firebase.auth().currentUser) {
                firebase.auth().signOut().catch(() => {});
            }
        } catch (e) {}
        window.location.replace("index.html");
    }
}

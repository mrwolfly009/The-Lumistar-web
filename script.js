// ===== The Lumistar - script.js (v3.2 - 4-Col PC Newspaper Flow + Load More + Safe Links) =====
// NOTE: auth.js must be loaded BEFORE this file.

const firebaseConfig = {
  apiKey: "AIzaSyDqU6HHGHAO3nrEwMQ0WEMMCtQeikMhgUw",
  authDomain: "the-lumistar-web.firebaseapp.com",
  databaseURL: "https://the-lumistar-web-default-rtdb.firebaseio.com/",
  projectId: "the-lumistar-web",
  storageBucket: "the-lumistar-web.firebasestorage.app",
  messagingSenderId: "343793935025",
  appId: "1:343793935025:web:fd92cd889c72f8ebb17890"
};

// Initialize Firebase
if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}
const db = firebase.database();

function lumiStorageGet(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
}

const currentUser = lumiStorageGet('currentUser') || 'Anonymous';
const journalistRole = lumiStorageGet('journalistRole') || 'junior';
const lumiRole = lumiStorageGet('userRole') || '';
const lumiUserKey = lumiStorageGet('currentUserKey') || currentUser.replace(/[.#$\[\]\/]/g, '_');

const LUMI_LIMITS = { title: 200, content: 50000, comment: 500, reply: 300, breaking: 200, byline: 40 };

// Global memory cache to store raw news data and fixed order between reloads
let allNewsCache = {};
let sortedNewsKeys = [];
let currentFilterVal = 'alltime';

// Pagination state for Viewer page
const VIEWER_PAGE_SIZE = 20;
const JOURNALIST_PAGE_SIZE = 50;
let oldestLoadedTs = null;
let hasMoreNews = true;
let isLoadingMore = false;
let hasInitialSnapshot = false;

// ---------- Safety helpers ----------
function escapeHtml(str) {
    const s = (str === null || str === undefined) ? '' : String(str);
    return s.replace(/[&<>"']/g, function (ch) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
}

function safeImageUrl(url) {
    const u = String(url || '').trim();
    if (/^https?:\/\//i.test(u)) return u;
    if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(u)) return u;
    return '';
}

function safeHttpUrl(url) {
    const u = String(url || '').trim();
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(u)) return '';
    return u;
}

function setBtn(btn, text, disabled) {
    if (!btn) return;
    btn.innerText = text;
    btn.disabled = disabled;
}

// Resize + compress an image file, then call onDone(base64)
function compressImage(file, onDone, onFail) {
    const name = ((file && file.name) || '').toLowerCase();
    const looksLikeImage = file && (/^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|bmp)$/.test(name));
    if (!looksLikeImage) {
        onFail('file type: ' + ((file && file.type) || 'unknown'));
        return;
    }

    function drawAndFinish(img) {
        let out = '';
        try {
            const maxSize = 600;
            let width = img.naturalWidth || img.width;
            let height = img.naturalHeight || img.height;
            if (!width || !height) { onFail('empty image'); return; }

            if (width > height) {
                if (width > maxSize) { height = Math.round(height * maxSize / width); width = maxSize; }
            } else {
                if (height > maxSize) { width = Math.round(width * maxSize / height); height = maxSize; }
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            out = canvas.toDataURL('image/jpeg', 0.55);
        } catch (err) {
            onFail('canvas error');
            return;
        }
        onDone(out);
    }

    function viaFileReader() {
        const reader = new FileReader();
        reader.onerror = function () { onFail('file read error'); };
        reader.onload = function (e) {
            const img = new Image();
            img.onerror = function () { onFail('image decode error'); };
            img.onload = function () { drawAndFinish(img); };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    let objUrl = null;
    try { objUrl = URL.createObjectURL(file); } catch (e) { objUrl = null; }

    if (objUrl) {
        const img = new Image();
        img.onload = function () { URL.revokeObjectURL(objUrl); drawAndFinish(img); };
        img.onerror = function () { URL.revokeObjectURL(objUrl); viaFileReader(); };
        img.src = objUrl;
    } else {
        viaFileReader();
    }
}

// 1. Clock Update
function updateClocks() {
    const clock1 = document.getElementById('clock1');
    if (!clock1) return;
    const now = new Date();
    clock1.innerText = now.toLocaleString('en-US', {
        weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
    });
}

// 2. Publish news (Secured with Database-Level Verification)
const fileInput = document.getElementById('fileInput');
if (fileInput) {
    fileInput.onchange = function () {
        if (this.files[0]) {
            const cancelImg = document.getElementById('cancelImg');
            if (cancelImg) cancelImg.style.display = 'inline-block';
        }
    };
}

function clearFile() {
    const f = document.getElementById('fileInput');
    if (f) f.value = "";
    const cancelImg = document.getElementById('cancelImg');
    if (cancelImg) cancelImg.style.display = 'none';
}

function publish() {
    const t = document.getElementById('tInput').value.trim();
    const iLink = document.getElementById('iInput').value.trim();
    const c = document.getElementById('cInput').value.trim();
    const f = document.getElementById('fileInput');
    const nameInput = document.getElementById('reporterInput');
    const hideCheck = document.getElementById('hideNameCheck');

    if (!t || !c) {
        alert("Headline and details are required!");
        return;
    }
    if (t.length > LUMI_LIMITS.title || c.length > LUMI_LIMITS.content) {
        alert("Headline ba details onek boro hoye geche!");
        return;
    }

    let byline = currentUser;
    if (hideCheck && hideCheck.checked) {
        byline = '';
    } else if (nameInput && nameInput.value.trim()) {
        byline = nameInput.value.trim();
    }
    if (byline.length > LUMI_LIMITS.byline) {
        alert("Reporter-er nam " + LUMI_LIMITS.byline + " okkhorer moddhe rakho!");
        return;
    }

    const publishBtn = document.querySelector('button[onclick="publish()"]');
    const originalText = publishBtn ? publishBtn.innerText : "PUBLISH NEWS";
    setBtn(publishBtn, "VERIFYING & PUBLISHING...", true);

    db.ref('users/' + lumiUserKey).once('value').then(function(snapshot) {
        const userData = snapshot.val();
        if (!userData || userData.role !== 'journalist') {
            alert("❌ Database Security Error: Apnar journalist-hisebe news publish korar permission nei!");
            setBtn(publishBtn, originalText, false);
            return;
        }

        if (f && f.files && f.files[0]) {
            compressImage(f.files[0], function (base64) {
                saveToFirebase(byline, t, base64, c, publishBtn, originalText);
            }, function (reason) {
                alert("Image-ta porte pari ni (" + reason + "). Abar select koro ba image chhara publish koro.");
                setBtn(publishBtn, originalText, false);
            });
        } else {
            saveToFirebase(byline, t, safeImageUrl(iLink), c, publishBtn, originalText);
        }
    }).catch(function(err) {
        console.error("Auth Verification Error:", err);
        alert("Verification korte somossa hoyeche!");
        setBtn(publishBtn, originalText, false);
    });
}

function saveToFirebase(reporter, title, imgSource, content, btnElement, originalText) {
    db.ref('news_portal').push({
        reporter: reporter,
        authorKey: lumiUserKey,
        authorName: currentUser,
        title: title,
        img: imgSource,
        content: content,
        date: new Date().toLocaleDateString('en-GB'),
        timestamp: Date.now()
    }).then(function () {
        alert("News Published Successfully!");
        document.getElementById('tInput').value = "";
        document.getElementById('iInput').value = "";
        document.getElementById('cInput').value = "";
        clearFile();
        setBtn(btnElement, originalText, false);
    }).catch(function (err) {
        console.error("Firebase Error:", err);
        alert("Publish korte somossa hoyeche. Abar chesta korun!");
        setBtn(btnElement, originalText, false);
    });
}

// --- ADS UPLOAD (Admin Only - Database Secured) ---
const adFileInput = document.getElementById('adFileInput');
if (adFileInput) {
    adFileInput.onchange = function () {
        if (this.files[0]) {
            const cancelAdImg = document.getElementById('cancelAdImg');
            if (cancelAdImg) cancelAdImg.style.display = 'inline-block';
        }
    };
}

function clearAdFile() {
    const f = document.getElementById('adFileInput');
    if (f) f.value = "";
    const cancelAdImg = document.getElementById('cancelAdImg');
    if (cancelAdImg) cancelAdImg.style.display = 'none';
}

function publishAd() {
    const title = document.getElementById('adTitleInput').value.trim();
    const link = document.getElementById('adImageInput').value.trim();
    const f = document.getElementById('adFileInput');

    if ((!f || !f.files[0]) && !link) {
        alert("Please provide an image URL or upload an ad image!");
        return;
    }

    const uploadBtn = document.querySelector('button[onclick="publishAd()"]');
    const originalText = uploadBtn ? uploadBtn.innerText : "UPLOAD AD";
    setBtn(uploadBtn, "VERIFYING ADMIN...", true);

    db.ref('users/' + lumiUserKey).once('value').then(function(snapshot) {
        const userData = snapshot.val();
        if (!userData || userData.role !== 'journalist' || userData.journalistRole !== 'admin') {
            alert("❌ Database Security Error: Shudhu Admin-i ad upload korte parbe!");
            setBtn(uploadBtn, originalText, false);
            return;
        }

        if (f && f.files && f.files[0]) {
            compressImage(f.files[0], function (base64) {
                saveAdToFirebase(title, base64, uploadBtn, originalText);
            }, function (reason) {
                alert("Ad image-ta porte pari ni (" + reason + "). Onno image dao.");
                setBtn(uploadBtn, originalText, false);
            });
        } else {
            const safeLink = safeImageUrl(link);
            if (!safeLink) {
                alert("Image link ta https:// diye shuru hote hobe!");
                setBtn(uploadBtn, originalText, false);
                return;
            }
            saveAdToFirebase(title, safeLink, uploadBtn, originalText);
        }
    }).catch(function(err) {
        console.error("Admin Verification Error:", err);
        alert("Verification-e somossa hoyeche!");
        setBtn(uploadBtn, originalText, false);
    });
}

function saveAdToFirebase(title, imgSrc, btnElement, originalText) {
    db.ref('portal_ads').push({
        title: title,
        img: imgSrc,
        timestamp: Date.now()
    }).then(function () {
        alert("Ad Uploaded Successfully!");
        document.getElementById('adTitleInput').value = "";
        document.getElementById('adImageInput').value = "";
        clearAdFile();
        setBtn(btnElement, originalText, false);
    }).catch(function (err) {
        console.error("Ad Upload Error:", err);
        alert("Ad upload korte somossa hoyeche!");
        setBtn(btnElement, originalText, false);
    });
}

// Ads rotation and countdown
const AD_SECONDS = 15;
let adsList = [];
let currentAdIndex = 0;
let adTimer = null;
let adTimeLeft = AD_SECONDS;

function updateAdCountdown() {
    const counterElem = document.getElementById('adCountdown');
    if (counterElem) counterElem.innerText = adTimeLeft + 's';
}

function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

function initAdsRotation() {
    const bannerContainer = document.getElementById('adBannerContainer');
    if (!bannerContainer) return;

    db.ref('portal_ads').on('value', function (snapshot) {
        const data = snapshot.val();
        adsList = data ? shuffleArray(Object.values(data)) : [];

        if (adTimer) { clearInterval(adTimer); adTimer = null; }

        if (adsList.length === 0) {
            bannerContainer.style.display = 'none';
            return;
        }

        currentAdIndex = 0;
        bannerContainer.style.display = 'block';
        showCurrentAd();

        if (adsList.length > 1) {
            adTimer = setInterval(function () {
                adTimeLeft--;
                if (adTimeLeft <= 0) {
                    currentAdIndex = (currentAdIndex + 1) % adsList.length;
                    if (currentAdIndex === 0) {
                        shuffleArray(adsList);
                    }
                    showCurrentAd();
                } else {
                    updateAdCountdown();
                }
            }, 1000);
        }
    });
}

function showCurrentAd() {
    const wrapper = document.getElementById('adContentWrapper');
    if (!wrapper || adsList.length === 0) return;

    adTimeLeft = AD_SECONDS;
    updateAdCountdown();

    const ad = adsList[currentAdIndex] || {};
    const adImg = safeImageUrl(ad.img);

    wrapper.innerHTML = `
        ${adImg ? `<img src="${escapeHtml(adImg)}" style="width: 100%; max-height: 350px; object-fit: cover; border: 1px solid #000; margin-bottom: 5px;">` : ''}
        ${ad.title ? `<p style="font-size:0.85rem; font-family:serif; margin:0; font-style:italic;">$ --- sponsored by ${escapeHtml(ad.title)} --- (ads)</p>` : ''}
    `;
}

// 3. Who can delete a news item?
function canDelete(item) {
    if (lumiRole !== 'journalist') return false;
    if (journalistRole === 'admin' || item.authorKey === lumiUserKey || item.reporter === currentUser) {
        return true;
    }
    return false;
}

// Keep open comment boxes + typed text when the feed refreshes
function captureUiState() {
    const openBoxes = [];
    const inputs = {};
    document.querySelectorAll('#newsFeed [id^="comment-box-"]').forEach(function (box) {
        if (box.style.display === 'block') openBoxes.push(box.id);
    });
    document.querySelectorAll('#newsFeed input[type="text"]').forEach(function (inp) {
        if (inp.id && inp.value) inputs[inp.id] = inp.value;
    });
    const active = document.activeElement && document.activeElement.id ? document.activeElement.id : '';
    return { openBoxes: openBoxes, inputs: inputs, active: active };
}

function restoreUiState(state) {
    state.openBoxes.forEach(function (id) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'block';
    });
    Object.keys(state.inputs).forEach(function (id) {
        if (!id.startsWith('comment-input-') && !id.startsWith('reply-input-')) {
            const el = document.getElementById(id);
            if (el) el.value = state.inputs[id];
        }
    });
    if (state.active) {
        const el = document.getElementById(state.active);
        if (el && el.focus) el.focus();
    }
}

// --- Custom Dropdown & Search Handlers ---
function openCustomDropdown(e) {
    if (e) e.stopPropagation();
    const list = document.getElementById('customDropdownList');
    if (!list) return;
    list.style.display = (list.style.display === 'block') ? 'none' : 'block';
}

document.addEventListener('click', function() {
    const list = document.getElementById('customDropdownList');
    if (list) list.style.display = 'none';
});

function selectFilter(val, label) {
    currentFilterVal = val;
    const btnText = document.getElementById('filterBtnText');
    if (btnText) btnText.innerText = label;

    const list = document.getElementById('customDropdownList');
    if (list) list.style.display = 'none';

    processAndRenderNews();
}

function handleSearchFilter() {
    processAndRenderNews();
}

// --- Pagination Helpers (Viewer Load More) ---
function computeOldestTimestamp(mapObj) {
    let minTs = null;
    Object.values(mapObj || {}).forEach(function (item) {
        if (item && typeof item.timestamp === 'number' && isFinite(item.timestamp)) {
            if (minTs === null || item.timestamp < minTs) minTs = item.timestamp;
        }
    });
    return minTs;
}

function updateLoadMoreUi() {
    const isJournalistPage = !!document.getElementById('tInput');
    const btn = document.getElementById('loadMoreBtn');
    const status = document.getElementById('loadMoreStatus');
    if (!btn) return;

    if (isJournalistPage) {
        btn.style.display = 'none';
        if (status) status.innerText = '';
        return;
    }

    const loadedCount = Object.keys(allNewsCache || {}).length;
    if (!hasMoreNews) {
        btn.style.display = 'none';
        if (status) {
            status.innerText = loadedCount > 0 ? ('Showing all loaded news (' + loadedCount + ').') : '';
        }
        return;
    }

    btn.style.display = 'inline-block';
    btn.disabled = isLoadingMore || oldestLoadedTs === null;
    btn.innerText = isLoadingMore ? 'Loading older news...' : 'Load more news';
    if (status) {
        status.innerText = loadedCount > 0 ? ('Loaded ' + loadedCount + ' articles so far.') : '';
    }
}

// Initial Listener (fast limit + sessionStorage stale-while-revalidate + Load More)
function initNewsListener() {
    const feed = document.getElementById('newsFeed');
    const isJournalistPage = !!document.getElementById('tInput');

    try {
        const cached = sessionStorage.getItem('lumi_news_cache_v1');
        if (cached && !isJournalistPage) {
            const parsed = JSON.parse(cached) || {};
            if (Object.keys(parsed).length > 0) {
                allNewsCache = Object.assign({}, parsed);
                oldestLoadedTs = computeOldestTimestamp(allNewsCache);
                processAndRenderNews();
                updateLoadMoreUi();
            }
        }
    } catch (e) {}

    const ref = isJournalistPage
        ? db.ref('news_portal').orderByChild('timestamp').limitToLast(JOURNALIST_PAGE_SIZE)
        : db.ref('news_portal').orderByChild('timestamp').limitToLast(VIEWER_PAGE_SIZE);

    ref.on('value', function (snapshot) {
        const latestBatch = snapshot.val() || {};
        const batchKeys = Object.keys(latestBatch);

        if (isJournalistPage) {
            allNewsCache = latestBatch;
            processAndRenderNews();
            updateLoadMoreUi();
            return;
        }

        // Preserve any older paginated items already loaded via loadMoreNews()
        allNewsCache = Object.assign({}, allNewsCache, latestBatch);

        const batchMinTs = computeOldestTimestamp(latestBatch);
        if (!hasInitialSnapshot || oldestLoadedTs === null) {
            oldestLoadedTs = batchMinTs;
        } else if (batchMinTs !== null && batchMinTs < oldestLoadedTs) {
            oldestLoadedTs = batchMinTs;
        }

        if (!hasInitialSnapshot) {
            hasMoreNews = batchKeys.length >= VIEWER_PAGE_SIZE;
            hasInitialSnapshot = true;
        } else if (batchKeys.length === 0 && Object.keys(allNewsCache).length === 0) {
            hasMoreNews = false;
        }

        try {
            if (batchKeys.length > 0) {
                sessionStorage.setItem('lumi_news_cache_v1', JSON.stringify(latestBatch));
            }
        } catch (e) {}

        processAndRenderNews();
        updateLoadMoreUi();
    }, function (err) {
        console.error('News listener error:', err);
        if (feed && !Object.keys(allNewsCache).length) {
            feed.innerHTML = '<p style="text-align:center; padding:20px;">News load korte somossa hoyeche. Retry koro.</p>';
        }
        updateLoadMoreUi();
    });
}

function loadMoreNews() {
    const isJournalistPage = !!document.getElementById('tInput');
    if (isJournalistPage || isLoadingMore || !hasMoreNews || oldestLoadedTs === null) return;

    isLoadingMore = true;
    updateLoadMoreUi();

    db.ref('news_portal')
        .orderByChild('timestamp')
        .endAt(oldestLoadedTs - 1)
        .limitToLast(VIEWER_PAGE_SIZE)
        .once('value')
        .then(function (snapshot) {
            const olderBatch = snapshot.val() || {};
            const keys = Object.keys(olderBatch);

            if (keys.length === 0) {
                hasMoreNews = false;
            } else {
                allNewsCache = Object.assign({}, olderBatch, allNewsCache);
                const olderMinTs = computeOldestTimestamp(olderBatch);
                if (olderMinTs !== null) {
                    oldestLoadedTs = (oldestLoadedTs === null) ? olderMinTs : Math.min(oldestLoadedTs, olderMinTs);
                }
                if (keys.length < VIEWER_PAGE_SIZE) {
                    hasMoreNews = false;
                }
                processAndRenderNews();
            }
        })
        .catch(function (err) {
            console.error('Load more error:', err);
            alert("Purano news load korte somossa hoyeche!");
        })
        .finally(function () {
            isLoadingMore = false;
            updateLoadMoreUi();
        });
}

// Build single news article element (unchanged markup & features)
function buildNewsArticle(item, isJournalistPage) {
    const safeId = escapeHtml(item.id);
    const art = document.createElement('article');
    art.className = 'news-item';

    let delBtn = '';
    if (isJournalistPage) {
        if (canDelete(item)) {
            delBtn = `<button onclick="del('${safeId}')" style="background:none; border:1px solid #000; cursor:pointer; font-weight:bold; color:red;">[X]</button>`;
        } else {
            delBtn = `<span style="font-size:0.7rem; font-style:italic; color:#666;">(Protected)</span>`;
        }
    }

    const content = String(item.content || '');
    let firstLetter = content.charAt(0);
    let restOfContent = content.slice(1);
    const banglaKar = /^[\u09BE-\u09CC\u09D7]/;
    if (restOfContent.length > 0 && banglaKar.test(restOfContent.charAt(0))) {
        firstLetter += restOfContent.charAt(0);
        restOfContent = restOfContent.slice(1);
    }
    const restHtml = parseMarkdown(restOfContent);

    const imgSrc = safeImageUrl(item.img);
    const reporterHtml = item.reporter
        ? `<div style="text-align: right; font-size: 0.8rem; font-style: italic; font-weight: bold; margin-top: 10px;">-- Reported by ${escapeHtml(item.reporter)}</div>`
        : '';

    const commentsObj = item.comments || {};
    const commentsList = Object.keys(commentsObj).map(function (commentId) {
        return Object.assign({ id: commentId }, commentsObj[commentId]);
    });

    art.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
            <h2 style="margin:0; font-family:serif;">${escapeHtml(item.title)}</h2>
            ${delBtn}
        </div>
        <p style="text-align:right; font-size:0.8rem; margin:5px 0; font-style: italic;">Pub: ${escapeHtml(item.date || '')}</p>
        ${imgSrc ? `<img src="${escapeHtml(imgSrc)}" loading="lazy" decoding="async" style="width:100%; border:1px solid #000; margin:10px 0;">` : ''}
        <p style="text-align:justify; line-height:1.6; font-size: 1.05rem;">
            <span class="drop-cap">${escapeHtml(firstLetter)}</span>${restHtml}
        </p>
        ${reporterHtml}

        <div style="display: flex; align-items: center; gap: 10px; margin-top: 15px; border-top: 1px dashed #ccc; padding-top: 10px;">
            <button onclick="voteNews('${safeId}', 'up')" style="background: #e0f2fe; border: 1px solid #0284c7; color: #0284c7; padding: 6px 14px; cursor: pointer; border-radius: 4px; font-weight: bold; display: flex; align-items: center; gap: 5px;">
                ▲ <span>${item.upVotes}</span>
            </button>
            <button onclick="voteNews('${safeId}', 'down')" style="background: #ffe4e6; border: 1px solid #e11d48; color: #e11d48; padding: 6px 14px; cursor: pointer; border-radius: 4px; font-weight: bold; display: flex; align-items: center; gap: 5px;">
                ▼ <span>${item.downVotes}</span>
            </button>
            <button onclick="toggleCommentSection('${safeId}')" style="background: #fdfbf7; border: 1px solid #000; color: #000; padding: 6px 14px; cursor: pointer; border-radius: 4px; font-weight: bold; display: flex; align-items: center; gap: 5px;">
                <i class="fa-solid fa-comment"></i> <span>${commentsList.length}</span>
            </button>

            <button onclick="shareArticle('${safeId}', '${escapeHtml(item.title)}')" style="background: #fdfbf7; border: 1px solid #000; color: #000; padding: 6px 14px; cursor: pointer; border-radius: 4px; font-weight: bold; display: flex; align-items: center; gap: 5px;">
                <i class="fa-solid fa-share-nodes"></i> Share
            </button>
        </div>

        <div id="comment-box-${safeId}" style="margin-top: 15px; background: #fdfbf7; padding: 12px; border: 1px solid #000; box-shadow: 2px 2px 0px rgba(0,0,0,0.8); display: none;">
            <h4 style="margin: 0 0 10px 0; font-size: 0.85rem; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 5px; font-family: serif;">
                <i class="fa-solid fa-comment" style="margin-right: 5px;"></i> COMMENTS (${commentsList.length})
            </h4>

            <div style="display: flex; gap: 5px; margin-bottom: 10px;">
                <input type="text" id="comment-input-${safeId}" maxlength="${LUMI_LIMITS.comment}" placeholder="Write a comment as ${escapeHtml(currentUser)}..." style="flex: 1; padding: 6px; border: 1px solid #000; background: #fff; font-size: 0.85rem;">
                <button onclick="addComment('${safeId}')" style="background: #000; color: #fff; border: 1px solid #000; padding: 6px 12px; cursor: pointer; font-size: 0.8rem; font-weight: bold; text-transform: uppercase;">SEND</button>
            </div>

            <div style="max-height: 250px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px;">
                ${commentsList.length === 0 ? '<p style="font-size:0.8rem; font-style:italic; color:#555; margin:5px 0;">No comments yet. Be the first one!</p>' : ''}
                ${commentsList.map(function (c) {
                    const safeCid = escapeHtml(c.id);
                    const repliesList = Object.values(c.replies || {});
                    return `
                        <div style="background: #fff; border: 1px solid #000; padding: 8px;">
                            <strong style="font-size: 0.8rem; color: #000; font-family: serif;">${escapeHtml(c.author)}:</strong>
                            <p style="font-size: 0.85rem; color: #222; margin: 4px 0;">${escapeHtml(c.text)}</p>

                            <div style="margin-left: 15px; margin-top: 6px; display: flex; flex-direction: column; gap: 4px; border-left: 2px solid #ccc; padding-left: 8px;">
                                ${repliesList.map(function (r) {
                                    return `
                                    <div style="background: #f9f9f9; border: 1px solid #ddd; padding: 4px 6px;">
                                        <strong style="font-size: 0.75rem; color: #333;">${escapeHtml(r.author)}:</strong>
                                        <span style="font-size: 0.8rem; color: #444;">${escapeHtml(r.text)}</span>
                                    </div>`;
                                }).join('')}
                            </div>

                            <div style="display: flex; gap: 4px; margin-top: 6px;">
                                <input type="text" id="reply-input-${safeCid}" maxlength="${LUMI_LIMITS.reply}" placeholder="Reply to ${escapeHtml(c.author)}..." style="flex: 1; padding: 4px; border: 1px solid #000; background: #fff; font-size: 0.75rem;">
                                <button onclick="addReply('${safeId}', '${safeCid}')" style="background: #000; color: #fff; border: 1px solid #000; padding: 4px 8px; cursor: pointer; font-size: 0.7rem; font-weight: bold; text-transform: uppercase;">REPLY</button>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;
    return art;
}

// 4. Optimized Main Render Function (4-column round-robin on PC >= 1024px)
function processAndRenderNews() {
    const feed = document.getElementById('newsFeed');
    if (!feed) return;

    const isJournalistPage = !!document.getElementById('tInput');
    const searchInput = document.getElementById('searchInput');
    const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
    const filterVal = currentFilterVal;

    const data = allNewsCache;
    if (!data || Object.keys(data).length === 0) {
        feed.innerHTML = '<p style="text-align:center; padding: 20px;">No news published yet.</p>';
        sortedNewsKeys = [];
        return;
    }

    const currentList = [];

    for (let key in data) {
        const itemData = data[key];

        let upCount = 0;
        let downCount = 0;
        if (itemData.votes) {
            Object.values(itemData.votes).forEach(function (v) {
                if (v === 'up') upCount++;
                if (v === 'down') downCount++;
            });
        }

        const commentsObj = itemData.comments || {};
        const commentCount = Object.keys(commentsObj).length;

        const newsItem = Object.assign({ id: key }, itemData, {
            upVotes: upCount,
            downVotes: downCount,
            commentCount: commentCount
        });

        if (query) {
            const titleText = (newsItem.title || '').toLowerCase();
            const contentText = (newsItem.content || '').toLowerCase();
            const reporterText = (newsItem.reporter || '').toLowerCase();
            const fullBylineText = ('reported by ' + reporterText).toLowerCase();

            if (!titleText.includes(query) && !contentText.includes(query) && !reporterText.includes(query) && !fullBylineText.includes(query)) {
                continue;
            }
        }

        currentList.push(newsItem);
    }

    if (currentList.length === 0) {
        feed.innerHTML = '<p style="text-align:center; padding: 20px; font-style: italic;"></p>';
        return;
    }

    currentList.sort(function (a, b) {
        const timeA = a.timestamp || 0;
        const timeB = b.timestamp || 0;

        if (filterVal === 'upvotes') return b.upVotes - a.upVotes;
        if (filterVal === 'downvotes') return b.downVotes - a.downVotes;
        if (filterVal === 'commented') return b.commentCount - a.commentCount;
        if (filterVal === 'oldest') return timeA - timeB;
        if (filterVal === 'latest') return timeB - timeA;
        return timeB - timeA;
    });

    sortedNewsKeys = currentList.map(function (item) { return item.id; });

    const uiState = captureUiState();
    const isDesktop = window.innerWidth >= 1024;

    if (isDesktop) {
        const wrapper = document.createElement('div');
        wrapper.className = 'lumi-newspaper-cols';

        const cols = [0, 1, 2, 3].map(function () {
            const col = document.createElement('div');
            col.className = 'lumi-news-col';
            wrapper.appendChild(col);
            return col;
        });

        sortedNewsKeys.forEach(function (id, index) {
            const item = currentList.find(function (x) { return x.id === id; });
            if (!item) return;

            const art = buildNewsArticle(item, isJournalistPage);
            cols[index % 4].appendChild(art);
        });

        feed.innerHTML = '';
        feed.appendChild(wrapper);
    } else {
        const fragment = document.createDocumentFragment();
        sortedNewsKeys.forEach(function (id) {
            const item = currentList.find(function (x) { return x.id === id; });
            if (!item) return;

            const art = buildNewsArticle(item, isJournalistPage);
            fragment.appendChild(art);
        });

        feed.innerHTML = '';
        feed.appendChild(fragment);
    }

    restoreUiState(uiState);
}

// Re-distribute columns cleanly when switching between mobile/tablet and PC widths
let lumiLastDesktopMode = (typeof window !== 'undefined') ? (window.innerWidth >= 1024) : false;
window.addEventListener('resize', function () {
    const nowDesktop = window.innerWidth >= 1024;
    if (nowDesktop !== lumiLastDesktopMode) {
        lumiLastDesktopMode = nowDesktop;
        if (Object.keys(allNewsCache).length > 0) {
            processAndRenderNews();
        }
    }
});

function toggleCommentSection(newsId) {
    const box = document.getElementById('comment-box-' + newsId);
    if (!box) return;
    if (box.style.display === 'none' || box.style.display === '') {
        box.style.display = 'block';
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
        box.style.display = 'none';
    }
}

function voteNews(newsId, type) {
    if (!currentUser || currentUser === 'Anonymous' || currentUser === 'Guest' || lumiRole === 'guest') {
        alert("Vote dite prothome login koro!");
        window.location.href = "index.html";
        return;
    }

    const voteRef = db.ref('news_portal/' + newsId + '/votes/' + lumiUserKey);

    voteRef.once('value').then(function (snapshot) {
        if (snapshot.val() === type) {
            return voteRef.remove();
        }
        return voteRef.set(type);
    }).catch(function (err) {
        console.error("Vote error:", err);
        alert("Vote korte somossa hoyeche!");
    });
}

function addComment(newsId) {
    const inputField = document.getElementById('comment-input-' + newsId);
    if (!inputField) return;

    if (!currentUser || currentUser === 'Anonymous' || currentUser === 'Guest' || lumiRole === 'guest') {
        alert("Comment korte prothome login koro!");
        window.location.href = "index.html";
        return;
    }

    const commentText = inputField.value.trim();
    if (!commentText) {
        alert("Khali comment kora jabe na!");
        return;
    }
    if (commentText.length > LUMI_LIMITS.comment) {
        alert("Comment onek boro!");
        return;
    }

    db.ref('news_portal/' + newsId + '/comments').push({
        author: currentUser,
        text: commentText,
        timestamp: Date.now()
    }).then(function () {
        inputField.value = '';
    }).catch(function (err) {
        console.error("Comment error:", err);
        alert("Comment korte somossa hoyeche!");
    });
}

function addReply(newsId, commentId) {
    const inputField = document.getElementById('reply-input-' + commentId);
    if (!inputField) return;

    if (!currentUser || currentUser === 'Anonymous' || currentUser === 'Guest' || lumiRole === 'guest') {
        alert("Reply korte prothome login koro!");
        window.location.href = "index.html";
        return;
    }

    const replyText = inputField.value.trim();
    if (!replyText) {
        alert("Khali reply kora jabe na!");
        return;
    }
    if (replyText.length > LUMI_LIMITS.reply) {
        alert("Reply onek boro!");
        return;
    }

    db.ref('news_portal/' + newsId + '/comments/' + commentId + '/replies').push({
        author: currentUser,
        text: replyText,
        timestamp: Date.now()
    }).then(function () {
        inputField.value = '';
    }).catch(function (err) {
        console.error("Reply error:", err);
        alert("Reply korte somossa hoyeche!");
    });
}

// Protected Delete: own posts only (Admin can delete all)
function del(id) {
    db.ref('news_portal/' + id).once('value').then(function (snapshot) {
        const post = snapshot.val();
        if (!post) return;

        if (!canDelete(post)) {
            alert("❌ Apni onno journalist-er post delete korte parben na!");
            return;
        }

        if (confirm("Are you sure you want to delete this article?")) {
            db.ref('news_portal/' + id).remove().then(function () {
                delete allNewsCache[id];
                processAndRenderNews();
                updateLoadMoreUi();
            }).catch(function(err) {
                console.error("Firebase Remove Error:", err);
                alert("Delete korte somossa hoyeche!");
            });
        }
    }).catch(function (err) {
        console.error("Delete error:", err);
        alert("Delete korte somossa hoyeche!");
    });
}

// Breaking News Update (Admin Only - Database Secured)
function updateBreaking() {
    const text = document.getElementById('breakingInput').value.trim();
    if (!text) {
        alert("Oi! Breaking news text kothay?");
        return;
    }
    if (text.length > LUMI_LIMITS.breaking) {
        alert("Breaking news onek boro!");
        return;
    }

    db.ref('users/' + lumiUserKey).once('value').then(function(snapshot) {
        const userData = snapshot.val();
        if (!userData || userData.role !== 'journalist' || userData.journalistRole !== 'admin') {
            alert("❌ Database Security Error: Shudhu Admin-i breaking news update korte parbe!");
            return;
        }

        db.ref('breakingNews').set({
            text: text,
            timestamp: Date.now()
        }).then(function () {
            alert("Breaking News Updated!");
            document.getElementById('breakingInput').value = "";
        }).catch(function (err) {
            console.error("Breaking error:", err);
            alert("Breaking news update korte somossa hoyeche!");
        });
    }).catch(function(err) {
        console.error("Verification error:", err);
        alert("Verification-e somossa hoyeche!");
    });
}

function listenBreaking() {
    const marquee = document.querySelector('.breaking-news-container marquee');
    if (!marquee) return;

    db.ref('breakingNews').on('value', function (snapshot) {
        const data = snapshot.val();
        if (data && data.text) {
            marquee.innerText = '*** ' + String(data.text) + ' ***';
        } else {
            marquee.innerText = "*** THE LUMISTAR: আহামরি সব আজাইরা News এখন আপনার চোখের সামনে  ***";
        }
    });
}

// 5. Weather
const WEATHER_API_KEY = "e9fa5ff4c995f29c349050bf3b4f3bc6";
const WEATHER_CITY = "Dhaka";
const WEATHER_ICONS = {
    Clear: 'fa-sun',
    Clouds: 'fa-cloud',
    Rain: 'fa-cloud-rain',
    Drizzle: 'fa-cloud-rain',
    Thunderstorm: 'fa-bolt',
    Snow: 'fa-snowflake',
    Mist: 'fa-smog',
    Haze: 'fa-smog',
    Fog: 'fa-smog',
    Smoke: 'fa-smog',
    Dust: 'fa-smog'
};

async function getTheWeather() {
    const tempElement = document.getElementById('temp');
    const condElement = document.getElementById('condition');
    const iconFont = document.getElementById('weather-icon-font');

    if (!tempElement) return;

    try {
        const res = await fetch('https://api.openweathermap.org/data/2.5/weather?q=' + WEATHER_CITY + '&appid=' + WEATHER_API_KEY + '&units=metric');
        if (!res.ok) return;

        const weatherData = await res.json();
        const main = (weatherData.weather && weatherData.weather[0] && weatherData.weather[0].main) || '';

        tempElement.innerText = Math.round(weatherData.main.temp) + "°C";
        if (condElement) condElement.innerText = main.toUpperCase();
        if (iconFont) iconFont.className = 'fa-solid ' + (WEATHER_ICONS[main] || 'fa-cloud');
    } catch (err) {
        console.log("Weather error:", err);
    }
}

// 6. Start everything (staggered non-blocking startup)
const originalOnload = window.onload;
window.onload = function () {
    console.log("App Started...");
    initNewsListener();
    updateClocks();
    setInterval(updateClocks, 1000);
    listenBreaking();

    setTimeout(function () {
        initAdsRotation();
        getTheWeather();
    }, 300);

    setInterval(getTheWeather, 30 * 60 * 1000);
    if (originalOnload) originalOnload();
};

// Share Article Function
function shareArticle(id, title) {
    const shareUrl = window.location.origin + window.location.pathname + '#news-' + id;

    if (navigator.share) {
        navigator.share({
            title: title,
            text: 'The Lumistar এ এই নিউজটি পড়ুন:',
            url: shareUrl,
        }).catch(err => console.log('Share error:', err));
    } else {
        navigator.clipboard.writeText(shareUrl).then(() => {
            alert("📋 Link Copy Done!");
        }).catch(err => {
            console.error('Clipboard error:', err);
            alert("Link Isn't Copied!");
        });
    }
}

// Rich Text Formatting Helper for Journalists
function formatText(openTag, closeTag) {
    const textarea = document.getElementById('cInput');
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;

    const selectedText = text.substring(start, end) || 'text';
    const replacement = openTag + selectedText + (closeTag || '');

    textarea.value = text.substring(0, start) + replacement + text.substring(end);
    textarea.focus();
    textarea.setSelectionRange(start + openTag.length, start + openTag.length + selectedText.length);
}

// Markdown + Safe Link Parser (Markdown links [label](https://...) & plain http/https URLs)
function parseMarkdown(text) {
    if (!text) return '';

    const tokens = [];
    function stashHtml(html) {
        const token = '@@LUMI_TOKEN_' + tokens.length + '@@';
        tokens.push(html);
        return token;
    }

    let parsed = String(text);
    parsed = parsed.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    // 1. Markdown links: [label](https://example.com)
    parsed = parsed.replace(/\[([^\[\]]+?)\]\((https?:\/\/[^\s<>"']+)\)/gi, function (_, label, url) {
        const safeUrl = safeHttpUrl(url);
        if (!safeUrl) return label;
        return stashHtml(
            '<a href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer" style="color:#0f4c81; text-decoration:underline; word-break:break-word;">' +
            label +
            '</a>'
        );
    });

    // 2. Underline: <u>text</u>
    parsed = parsed.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/gi, function (_, inner) {
        return stashHtml('<u>' + inner + '</u>');
    });

    // 3. Bold: **text**
    parsed = parsed.replace(/\*\*([\s\S]*?)\*\*/g, function (_, inner) {
        return stashHtml('<strong>' + inner + '</strong>');
    });

    // 4. Italic: *text*
    parsed = parsed.replace(/\*([^*\n]+?)\*/g, function (_, inner) {
        return stashHtml('<em>' + inner + '</em>');
    });

    // 5. Auto-link bare http/https URLs (trim trailing punctuation)
    parsed = parsed.replace(/(^|[\s(>])(https?:\/\/[^\s<>"']+)/gi, function (_, prefix, rawUrl) {
        let cleanUrl = rawUrl;
        let trailing = '';
        const matchTrail = cleanUrl.match(/([.,!?;:)\]]+)$/);
        if (matchTrail) {
            trailing = matchTrail[1];
            cleanUrl = cleanUrl.slice(0, -trailing.length);
        }
        const safeUrl = safeHttpUrl(cleanUrl);
        if (!safeUrl) return prefix + rawUrl;
        return prefix + stashHtml(
            '<a href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer" style="color:#0f4c81; text-decoration:underline; word-break:break-word;">' +
            escapeHtml(safeUrl) +
            '</a>'
        ) + trailing;
    });

    // 6. Restore stashed HTML tokens (and also allow <u>/<strong>/<em> inside link labels)
    parsed = parsed.replace(/@@LUMI_TOKEN_(\d+)@@/g, function (_, idx) {
        return tokens[Number(idx)] || '';
    });

    // 7. Line breaks
    parsed = parsed.replace(/\n/g, '<br>');
    return parsed;
}

// --- LUMISTAR MINI RADIO (CUSTOM DROP-UP) ---
let isRadioPlaying = false;
let currentStationUrl = "https://stream.zeno.fm/0r0xa792kwzuv";

// --- VICE CITY FM (6H 8M 57S / 24H LOOP + LATE-JOIN SYNC) ---
const VICE_CITY_FM_URL = "https://www.dropbox.com/scl/fi/436hgv9s8hlvwu2evy33n/Vice-City-FM-GTA-6-I-Official-Radio-Station.-yebovl.mp3?rlkey=zd1pkzvstjahmfe5u4bqf1539&st=qjm9f362&raw=1";
const VICE_CITY_FM_DURATION_SEC = (6 * 3600) + (8 * 60) + 57;

let isViceCityFmActive = false;

function getViceCityFmSeekSeconds() {
    const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Dhaka" }));
    const totalSecondsSinceMidnight =
        (now.getHours() * 3600) + (now.getMinutes() * 60) + now.getSeconds();
    return totalSecondsSinceMidnight % VICE_CITY_FM_DURATION_SEC;
}

function playViceCityFm() {
    const audio = document.getElementById('lumiAudio');
    const status = document.getElementById('radioStatus');
    const nameElem = document.getElementById('currentStationName');
    const btn = document.getElementById('radioToggleBtn');
    if (!audio) return;

    if (nameElem) nameElem.innerText = "Vice City FM";
    if (status) {
        status.innerText = "TUNING...";
        status.style.color = "#facc15";
    }

    const targetSeek = getViceCityFmSeekSeconds();
    audio.pause();
    audio.loop = true;
    audio.preload = "metadata";
    audio.src = VICE_CITY_FM_URL;

    audio.onloadedmetadata = function () {
        const realDuration = (audio.duration && isFinite(audio.duration) && audio.duration > 0)
            ? audio.duration
            : VICE_CITY_FM_DURATION_SEC;
        try {
            audio.currentTime = targetSeek % realDuration;
        } catch (e) {
            console.warn("Seek skipped:", e);
        }
        audio.onloadedmetadata = null;
    };

    audio.onerror = function () {
        console.error("Vice City FM audio error:", audio.error);
        isRadioPlaying = false;
        if (btn) {
            btn.innerText = "▶ PLAY";
            btn.style.background = "#f4ecd8";
            btn.style.color = "#000";
        }
        if (status) {
            status.innerText = "ERROR";
            status.style.color = "#ef4444";
        }
    };

    audio.play().then(() => {
        isRadioPlaying = true;
        if (btn) {
            btn.innerText = "PAUSE";
            btn.style.background = "#dc2626";
            btn.style.color = "#fff";
        }
        if (status) {
            status.innerText = "ON AIR";
            status.style.color = "#4ade80";
        }
    }).catch(err => {
        console.error("Vice City FM play() error:", err && err.name, err && err.message);
        isRadioPlaying = false;
        if (btn) {
            btn.innerText = "▶ PLAY";
            btn.style.background = "#f4ecd8";
            btn.style.color = "#000";
        }
        if (status) {
            status.innerText = "ERROR";
            status.style.color = "#ef4444";
        }
    });
}

function toggleStationMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('stationDropUpList');
    if (!menu) return;
    menu.style.display = (menu.style.display === 'flex') ? 'none' : 'flex';
}

document.addEventListener('click', function() {
    const menu = document.getElementById('stationDropUpList');
    if (menu && menu.style.display === 'flex') {
        menu.style.display = 'none';
    }
});

function selectStation(url, name) {
    const nameElem = document.getElementById('currentStationName');
    const menu = document.getElementById('stationDropUpList');
    if (nameElem) nameElem.innerText = name;
    if (menu) menu.style.display = 'none';

    if (url === 'VICE_CITY_FM_6H') {
        isViceCityFmActive = true;
        playViceCityFm();
        return;
    }

    isViceCityFmActive = false;
    currentStationUrl = url;

    const audio = document.getElementById('lumiAudio');
    const status = document.getElementById('radioStatus');
    if (!audio) return;

    audio.loop = false;
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.src = currentStationUrl;

    if (isRadioPlaying) {
        if (status) {
            status.innerText = "LOADING...";
            status.style.color = "#facc15";
        }
        audio.play().then(() => {
            if (status) {
                status.innerText = "ON AIR";
                status.style.color = "#4ade80";
            }
        }).catch(() => {
            if (status) {
                status.innerText = "ERROR";
                status.style.color = "#ef4444";
            }
        });
    }
}

function toggleRadio() {
    const audio = document.getElementById('lumiAudio');
    const btn = document.getElementById('radioToggleBtn');
    const status = document.getElementById('radioStatus');

    if (!audio) return;

    if (!isRadioPlaying) {
        if (isViceCityFmActive) {
            playViceCityFm();
            return;
        }

        if (!audio.src) {
            audio.src = currentStationUrl;
        }
        if (status) {
            status.innerText = "LOADING...";
            status.style.color = "#facc15";
        }
        audio.play().then(() => {
            isRadioPlaying = true;
            if (btn) {
                btn.innerText = "PAUSE";
                btn.style.background = "#dc2626";
                btn.style.color = "#fff";
            }
            if (status) {
                status.innerText = "ON AIR";
                status.style.color = "#4ade80";
            }
        }).catch(err => {
            console.error("Radio stream error:", err);
            if (status) {
                status.innerText = "ERROR";
                status.style.color = "#ef4444";
            }
            alert("এই স্টেশনটি এখন অফলাইন আছে, অন্য স্টেশন সিলেক্ট করুন।");
        });
    } else {
        audio.pause();
        isRadioPlaying = false;
        if (btn) {
            btn.innerText = "▶ PLAY";
            btn.style.background = "#f4ecd8";
            btn.style.color = "#000";
        }
        if (status) {
            status.innerText = "OFF";
            status.style.color = "#aaa";
        }
    }
}

// --- READER FEEDBACK SYSTEM (SECURE & VISIBLE) ---
function toggleFeedbackModal() {
    let modal = document.getElementById('feedbackModal');
    if (!modal) {
        createFeedbackModal();
        modal = document.getElementById('feedbackModal');
    }

    if (modal.style.display !== 'flex') {
        loadFeedbacks();
        modal.style.display = 'flex';
    } else {
        modal.style.display = 'none';
    }
}

function createFeedbackModal() {
    const isJournalist = (lumiRole === 'journalist');

    const modalHtml = `
        <div id="feedbackModal" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.6); z-index:10000; justify-content:center; align-items:center; font-family:monospace; box-sizing:border-box; padding: 10px;">
            <div style="background:#fdfbf7; border:2px solid #000; width:100%; max-width:450px; max-height:85vh; padding:15px; box-shadow:4px 4px 0px rgba(0,0,0,0.8); display:flex; flex-direction:column; box-sizing:border-box;">
                <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:8px; margin-bottom:12px; flex-shrink:0;">
                    <h3 style="margin:0; font-family:serif; font-size:1.05rem;"><i class="fa-solid fa-envelope" style="margin-right:6px;"></i> READER FEEDBACK & IDEAS</h3>
                    <button onclick="toggleFeedbackModal()" style="background:none; border:none; font-weight:bold; font-size:1.2rem; cursor:pointer;">[X]</button>
                </div>

                <div style="margin-bottom:12px; flex-shrink:0;">
                    <label style="font-size:0.75rem; font-weight:bold; display:block; margin-bottom:4px;">SUBMIT YOUR IDEA/FEEDBACK:</label>
                    <textarea id="feedbackText" rows="3" placeholder="Write your suggestion here..." style="width:100%; padding:8px; border:1px solid #000; background:#fff; font-family:inherit; font-size:0.8rem; box-sizing:border-box;"></textarea>
                    <button onclick="submitFeedback()" style="width:100%; margin-top:6px; background:#000; color:#fff; border:1px solid #000; padding:6px; font-weight:bold; cursor:pointer; font-family:serif; text-transform:uppercase; font-size:0.8rem;">SUBMIT FEEDBACK</button>
                </div>

                <div style="font-size:0.8rem; font-weight:bold; margin-bottom:4px; text-transform:uppercase; border-top:1px dashed #000; padding-top:8px;">Recent Feedbacks (${isJournalist ? 'Journalist Management Mode' : 'Public View'})</div>
                <div id="feedbackListContainer" style="overflow-y:auto; flex-grow:1; display:flex; flex-direction:column; gap:8px; max-height:220px; padding-right:2px;">
                    <p style="font-style:italic; font-size:0.75rem; color:#666; text-align:center;">Loading feedbacks...</p>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function submitFeedback() {
    if (!currentUser || currentUser === 'Anonymous' || currentUser === 'Guest' || lumiRole === 'guest') {
        alert("❌ Feedback dite prothome login koro!");
        window.location.href = "index.html";
        return;
    }

    const textInput = document.getElementById('feedbackText');
    if (!textInput) return;
    const text = textInput.value.trim();

    if (!text) {
        alert("Feedback text khali rakha jabe na!");
        return;
    }

    db.ref('reader_feedback').push({
        author: currentUser,
        authorKey: lumiUserKey,
        text: text,
        timestamp: Date.now(),
        status: 'active'
    }).then(function() {
        alert("Feedback submitted successfully!");
        textInput.value = '';
        loadFeedbacks();
    }).catch(function(err) {
        console.error("Feedback error:", err);
        alert("Feedback submit korte somossa hoyeche.");
    });
}

function loadFeedbacks() {
    const container = document.getElementById('feedbackListContainer');
    if (!container) return;

    db.ref('reader_feedback').orderByChild('timestamp').limitToLast(30).once('value').then(function(snapshot) {
        const data = snapshot.val();
        if (!data) {
            container.innerHTML = '<p style="font-style:italic; font-size:0.75rem; color:#666; text-align:center;">No feedback submitted yet.</p>';
            return;
        }

        let html = '';
        const list = [];
        Object.keys(data).forEach(function(key) {
            list.push(Object.assign({ id: key }, data[key]));
        });

        list.sort(function(a, b) { return b.timestamp - a.timestamp; });

        const isJournalist = (lumiRole === 'journalist');

        list.forEach(function(item) {
            const safeId = escapeHtml(item.id);
            const author = escapeHtml(item.author || 'Anonymous');
            const text = escapeHtml(item.text || '');
            const isStruck = item.status === 'struck';

            let strikeBtn = '';
            if (isJournalist) {
                strikeBtn = `<button onclick="toggleStrikeFeedback('${safeId}', '${item.status || 'active'}')" style="background:#f2e9d2; border:1px solid #000; font-size:0.65rem; cursor:pointer; padding:2px 6px; font-weight:bold;">${isStruck ? 'UNSTRIKE' : 'STRIKE'}</button>`;
            }

            let deleteBtn = '';
            if (isJournalist || item.authorKey === lumiUserKey || currentUser === item.author) {
                deleteBtn = `<button onclick="deleteFeedback('${safeId}')" style="background:#fee2e2; border:1px solid #ef4444; color:#ef4444; font-size:0.65rem; cursor:pointer; padding:2px 6px; font-weight:bold;">DELETE</button>`;
            }

            let actionBtns = '';
            if (strikeBtn || deleteBtn) {
                actionBtns = `
                    <div style="display:flex; gap:6px; margin-top:4px; justify-content:flex-end;">
                        ${strikeBtn}
                        ${deleteBtn}
                    </div>
                `;
            }

            html += `
                <div style="background:#fff; border:1px solid #000; padding:8px; font-size:0.78rem; box-sizing:border-box;">
                    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #eee; padding-bottom:3px; margin-bottom:4px;">
                        <strong style="font-family:serif;">${author}</strong>
                        <span style="font-size:0.65rem; color:#666;">${new Date(item.timestamp).toLocaleDateString()}</span>
                    </div>
                    <p style="margin:4px 0; color:#222; word-break:break-word; ${isStruck ? 'text-decoration:line-through; color:#888;' : ''}">${text}</p>
                    ${actionBtns}
                </div>
            `;
        });

        container.innerHTML = html;
    }).catch(function(err) {
        console.error("Load feedback error:", err);
        container.innerHTML = '<p style="font-size:0.75rem; color:red; text-align:center;">Failed to load feedbacks.</p>';
    });
}

function deleteFeedback(id) {
    if (confirm("Are you sure you want to delete this feedback?")) {
        db.ref('reader_feedback/' + id).remove().then(function() {
            loadFeedbacks();
        }).catch(function(err) {
            alert("Delete korte somossa hoyeche!");
        });
    }
}

function toggleStrikeFeedback(id, currentStatus) {
    const newStatus = (currentStatus === 'struck') ? 'active' : 'struck';
    db.ref('reader_feedback/' + id).update({ status: newStatus }).then(function() {
        loadFeedbacks();
    }).catch(function(err) {
        alert("Update korte somossa hoyeche!");
    });
}

/*
---ARU-LAB.SPACE---ALMATY---2026---
Authentication module managing database login, creation, profile selections, and WebAuthn biometrics (v2).
Uses WebAuthn PRF hardware key derivation when available, with non-extractable IndexedDB CryptoKey fallback.
---chat.aru-lab.space---PWA---
*/

const BIO_IDB_NAME = 'aru_bio_keystore';
const BIO_IDB_STORE = 'keys';

export const Auth = {

    // Cryptographic algorithm configuration
    algo: {
        name: 'PBKDF2',
        hash: 'SHA-256',
        iterations: 100000
    },

    async hashPassword(password) {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const key = await this._deriveKey(password, salt);
        return this._toHex(salt) + ':' + this._toHex(key);
    },

    async verifyPassword(password, storedHash) {
        if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
            return false;
        }
        const [saltHex, correctKeyHex] = storedHash.split(':');
        if (!saltHex || !correctKeyHex) return false;
        const salt = this._fromHex(saltHex);
        if (!salt.length) return false;
        const derivedKey = await this._deriveKey(password, salt);
        const derivedKeyHex = this._toHex(derivedKey);
        return derivedKeyHex === correctKeyHex;
    },

    // --- IndexedDB Keystore for non-extractable WebAuthn keys ---

    _openKeyDb() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                return reject(new Error('IndexedDB unavailable'));
            }
            const req = indexedDB.open(BIO_IDB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(BIO_IDB_STORE)) {
                    db.createObjectStore(BIO_IDB_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('Failed to open keystore'));
        });
    },

    async _putBioKey(storageKey, cryptoKey) {
        const db = await this._openKeyDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(BIO_IDB_STORE, 'readwrite');
            tx.objectStore(BIO_IDB_STORE).put(cryptoKey, storageKey);
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error || new Error('Key write failed')); };
        });
    },

    async _getBioKey(storageKey) {
        const db = await this._openKeyDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(BIO_IDB_STORE, 'readonly');
            const req = tx.objectStore(BIO_IDB_STORE).get(storageKey);
            req.onsuccess = () => { db.close(); resolve(req.result || null); };
            req.onerror = () => { db.close(); reject(req.error || new Error('Key read failed')); };
        });
    },

    async _deleteBioKey(storageKey) {
        try {
            const db = await this._openKeyDb();
            await new Promise((resolve) => {
                const tx = db.transaction(BIO_IDB_STORE, 'readwrite');
                tx.objectStore(BIO_IDB_STORE).delete(storageKey);
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); resolve(); };
            });
        } catch (_) {}
    },

    // --- Web Authentication API (WebAuthn / Biometrics) ---

    isWebAuthnSupported() {
        return !!(window.PublicKeyCredential &&
                  navigator.credentials &&
                  navigator.credentials.create &&
                  navigator.credentials.get);
    },

    async isPlatformAuthenticatorAvailable() {
        if (!this.isWebAuthnSupported()) return false;
        try {
            if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
                return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
            }
        } catch (e) {
            console.warn('Error checking platform authenticator availability', e);
        }
        return false;
    },

    getBiometricsKey(dbIdentifier = 'default') {
        const safe = (dbIdentifier || 'default').replace(/[^a-z0-9_-]/gi, '_');
        return `aru_bio_${safe}`;
    },

    hasBiometrics(dbIdentifier = 'default') {
        try {
            const key = this.getBiometricsKey(dbIdentifier);
            const val = localStorage.getItem(key);
            return !!val;
        } catch (e) {
            return false;
        }
    },

    getBiometricsMode(dbIdentifier = 'default') {
        try {
            const key = this.getBiometricsKey(dbIdentifier);
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const record = JSON.parse(raw);
            if (!record || typeof record !== 'object') return null;
            if (record.version === 2 && record.mode === 'prf') return 'prf';
            if (record.version === 2 && record.mode === 'idb-key') return 'idb-key';
            if (record.credId) return 'legacy';
            return null;
        } catch (e) {
            return null;
        }
    },

    removeBiometrics(dbIdentifier = 'default') {
        try {
            const key = this.getBiometricsKey(dbIdentifier);
            localStorage.removeItem(key);
            this._deleteBioKey(key);
            return true;
        } catch (e) {
            return false;
        }
    },

    async _sealIdbKeyRecord(password, rawCredIdBytes, storageKey) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aesKey = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false, // non-extractable
            ['encrypt', 'decrypt']
        );
        await this._putBioKey(storageKey, aesKey);
        const encryptedPass = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            aesKey,
            new TextEncoder().encode(password)
        );
        const record = {
            version: 2,
            mode: 'idb-key',
            credId: this._toHex(rawCredIdBytes),
            iv: this._toHex(iv),
            ciphertext: this._toHex(new Uint8Array(encryptedPass)),
            registeredAt: Date.now()
        };
        localStorage.setItem(storageKey, JSON.stringify(record));
        return record;
    },

    async registerBiometrics(password, dbIdentifier = 'default', username = 'Aru User') {
        if (!this.isWebAuthnSupported()) {
            throw new Error('WebAuthn is not supported');
        }

        const challenge = crypto.getRandomValues(new Uint8Array(32));
        const userId = crypto.getRandomValues(new Uint8Array(16));
        const prfSalt = crypto.getRandomValues(new Uint8Array(32));
        const storageKey = this.getBiometricsKey(dbIdentifier);

        const createOptions = {
            publicKey: {
                challenge: challenge,
                rp: {
                    name: 'Aru AI',
                    id: window.location.hostname || 'localhost'
                },
                user: {
                    id: userId,
                    name: username || 'aru-user',
                    displayName: username || 'Aru AI'
                },
                pubKeyCredParams: [
                    { type: 'public-key', alg: -7 },   // ES256
                    { type: 'public-key', alg: -257 }  // RS256
                ],
                authenticatorSelection: {
                    authenticatorAttachment: 'platform',
                    userVerification: 'required',
                    requireResidentKey: false
                },
                extensions: {
                    prf: { eval: { first: prfSalt } }
                },
                timeout: 60000,
                attestation: 'none'
            }
        };

        const credential = await navigator.credentials.create(createOptions);
        if (!credential) {
            throw new Error('Biometric registration was cancelled or failed.');
        }

        const ext = typeof credential.getClientExtensionResults === 'function'
            ? (credential.getClientExtensionResults() || {})
            : {};
        const prfBytes = ext.prf && ext.prf.results && ext.prf.results.first
            ? new Uint8Array(ext.prf.results.first)
            : null;

        const rawCredBytes = new Uint8Array(credential.rawId);

        if (prfBytes && prfBytes.length >= 16) {
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const keyDigest = await crypto.subtle.digest('SHA-256', prfBytes);
            const aesKey = await crypto.subtle.importKey(
                'raw',
                keyDigest,
                { name: 'AES-GCM' },
                false,
                ['encrypt', 'decrypt']
            );
            const encryptedPass = await crypto.subtle.encrypt(
                { name: 'AES-GCM', iv },
                aesKey,
                new TextEncoder().encode(password)
            );
            const record = {
                version: 2,
                mode: 'prf',
                credId: this._toHex(rawCredBytes),
                prfSalt: this._toHex(prfSalt),
                iv: this._toHex(iv),
                ciphertext: this._toHex(new Uint8Array(encryptedPass)),
                registeredAt: Date.now()
            };
            await this._deleteBioKey(storageKey);
            localStorage.setItem(storageKey, JSON.stringify(record));
            return true;
        }

        // Fallback for platform authenticators without PRF support: store a non-extractable CryptoKey in IndexedDB
        await this._sealIdbKeyRecord(password, rawCredBytes, storageKey);
        return true;
    },

    async authenticateBiometrics(dbIdentifier = 'default') {
        if (!this.isWebAuthnSupported()) {
            throw new Error('WebAuthn is not supported');
        }

        const storageKey = this.getBiometricsKey(dbIdentifier);
        const recordRaw = localStorage.getItem(storageKey);
        if (!recordRaw) {
            throw new Error('Biometrics not configured on this device.');
        }

        const record = JSON.parse(recordRaw);
        const credId = this._fromHex(record.credId);
        const challenge = crypto.getRandomValues(new Uint8Array(32));

        const getOptions = {
            publicKey: {
                challenge: challenge,
                rpId: window.location.hostname || 'localhost',
                allowCredentials: [{
                    type: 'public-key',
                    id: credId,
                    transports: ['internal']
                }],
                userVerification: 'required',
                timeout: 60000
            }
        };

        if (record.version === 2 && record.mode === 'prf' && record.prfSalt) {
            getOptions.publicKey.extensions = {
                prf: { eval: { first: this._fromHex(record.prfSalt) } }
            };
        }

        const assertion = await navigator.credentials.get(getOptions);
        if (!assertion) {
            throw new Error('Biometric authentication cancelled');
        }

        const iv = this._fromHex(record.iv);
        const ciphertext = this._fromHex(record.ciphertext);

        if (record.version === 2 && record.mode === 'prf') {
            const ext = typeof assertion.getClientExtensionResults === 'function'
                ? (assertion.getClientExtensionResults() || {})
                : {};
            const prfBytes = ext.prf && ext.prf.results && ext.prf.results.first
                ? new Uint8Array(ext.prf.results.first)
                : null;
            if (!prfBytes || prfBytes.length < 16) {
                throw new Error('WebAuthn PRF secret unavailable');
            }
            const keyDigest = await crypto.subtle.digest('SHA-256', prfBytes);
            const aesKey = await crypto.subtle.importKey('raw', keyDigest, { name: 'AES-GCM' }, false, ['decrypt']);
            const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
            return new TextDecoder().decode(decrypted);
        }

        if (record.version === 2 && record.mode === 'idb-key') {
            const aesKey = await this._getBioKey(storageKey);
            if (!aesKey) {
                throw new Error('Biometric keystore entry missing; please re-enable biometrics.');
            }
            const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
            return new TextDecoder().decode(decrypted);
        }

        // Legacy v1 seamless upgrade: decrypt once after userVerification assertion and migrate to v2 idb-key
        const salt = this._fromHex(record.salt);
        const rawAuthData = new Uint8Array(assertion.rawId);
        const derivationSalt = new Uint8Array(salt.length + rawAuthData.length);
        derivationSalt.set(salt, 0);
        derivationSalt.set(rawAuthData, salt.length);

        const derivedKeyMaterial = await crypto.subtle.digest('SHA-256', derivationSalt);
        const legacyKey = await crypto.subtle.importKey('raw', derivedKeyMaterial, { name: 'AES-GCM' }, false, ['decrypt']);
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, legacyKey, ciphertext);
        const plainPassword = new TextDecoder().decode(decrypted);

        try {
            await this._sealIdbKeyRecord(plainPassword, rawAuthData, storageKey);
        } catch (migErr) {
            console.warn('Biometric v2 migration deferred:', migErr);
        }

        return plainPassword;
    },

    // Internal cryptographic helper methods

    async _deriveKey(password, salt) {
        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey(
            'raw',
            enc.encode(password),
            { name: 'PBKDF2' },
            false,
            ['deriveBits', 'deriveKey']
        );

        const strictKey = await crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: salt,
                iterations: this.algo.iterations,
                hash: this.algo.hash
            },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt', 'decrypt']
        );

        const raw = await crypto.subtle.exportKey('raw', strictKey);
        return new Uint8Array(raw);
    },

    _toHex(buffer) {
        return Array.from(buffer).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    _fromHex(hexString) {
        const clean = String(hexString || '').match(/.{1,2}/g);
        if (!clean) return new Uint8Array(0);
        return new Uint8Array(clean.map(byte => parseInt(byte, 16)));
    }
};

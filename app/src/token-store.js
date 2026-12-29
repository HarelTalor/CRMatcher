'use strict';

const fs = require('node:fs');

// Keeps the sign-in in one file, encrypted by Windows for this user. Without encryption nothing is saved.
function createTokenStore(file, safeStorage) {
  function clear() {
    fs.rmSync(file, { force: true });
  }

  return {
    clear,
    load() {
      try {
        const session = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
        return typeof session?.accessToken === 'string' ? session : null;
      } catch {
        return null; // No file, or it was made by another Windows user
      }
    },
    save(session) {
      try {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('no encryption');
        // Write beside it and swap, so a crash never leaves half a file
        fs.writeFileSync(`${file}.new`, safeStorage.encryptString(JSON.stringify(session)));
        fs.renameSync(`${file}.new`, file);
        return true;
      } catch {
        clear(); // An older token would no longer work
        return false;
      }
    },
  };
}

module.exports = { createTokenStore };

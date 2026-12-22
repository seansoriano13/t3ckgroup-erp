/**
 * Locks and opens the recovery copies. Byte-compatible with
 * `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt`, so a copy can be opened without this code:
 *   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in copy.dump.enc -out copy.dump
 */
import { createCipheriv, createDecipheriv, createHash, pbkdf2, pbkdf2Sync, randomBytes } from "node:crypto"
import { promisify } from "node:util"
import { SafeError } from "./backupSettings.mjs"

const MAGIC = Buffer.from("Salted__")
const CIPHER = "aes-256-cbc"

const KEY_DERIVATION = [600000, 48, "sha256"]
const split = (bytes) => [bytes.subarray(0, 32), bytes.subarray(32)]
const keyAndIv = (passphrase, salt) => split(pbkdf2Sync(passphrase, salt, ...KEY_DERIVATION))

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

function seal(plain, salt, keys) {
  const cipher = createCipheriv(CIPHER, ...keys)
  return Buffer.concat([MAGIC, salt, cipher.update(plain), cipher.final()])
}

export function lockBytes(plain, passphrase) {
  const salt = randomBytes(8)
  return seal(plain, salt, keyAndIv(passphrase, salt))
}

/** The same result, with the slow key derivation off the main thread: for copying many files at once. */
export async function lockBytesAsync(plain, passphrase) {
  const salt = randomBytes(8)
  return seal(plain, salt, split(await promisify(pbkdf2)(passphrase, salt, ...KEY_DERIVATION)))
}

/**
 * CBC carries no checksum: a wrong password usually fails here but can, rarely, give back garbage.
 * Callers that must be sure compare sha256 with the manifest.
 */
const refused = () => new SafeError("Could not open the copy: wrong password or damaged file.")

function saltOf(locked) {
  if (locked.length < 32 || !locked.subarray(0, 8).equals(MAGIC)) throw refused()
  return locked.subarray(8, 16)
}

export const unlockBytes = (locked, passphrase) => open(locked, keyAndIv(passphrase, saltOf(locked)))

/** For opening many files at once. */
export async function unlockBytesAsync(locked, passphrase) {
  return open(locked, split(await promisify(pbkdf2)(passphrase, saltOf(locked), ...KEY_DERIVATION)))
}

function open(locked, keys) {
  const decipher = createDecipheriv(CIPHER, ...keys)
  try {
    return Buffer.concat([decipher.update(locked.subarray(16)), decipher.final()])
  } catch {
    throw refused()
  }
}

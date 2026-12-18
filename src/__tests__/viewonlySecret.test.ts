process.env.JWT_SECRET = 'test-secret';
import { decryptViewonlyPassword, encryptViewonlyPassword, isEncrypted } from '../lib/viewonlySecret';

describe('chiffrement du mot de passe lecture seule', () => {
  it('chiffre de façon réversible et non déterministe', () => {
    const a = encryptViewonlyPassword('abc12345');
    const b = encryptViewonlyPassword('abc12345');
    expect(a).not.toContain('abc12345');
    expect(a).not.toBe(b);
    expect(isEncrypted(a)).toBe(true);
    expect(decryptViewonlyPassword(a)).toBe('abc12345');
  });

  it('accepte une valeur héritée en clair', () => {
    expect(decryptViewonlyPassword('ancienmdp')).toBe('ancienmdp');
  });

  it('renvoie null si la clé a changé ou la valeur est altérée', () => {
    const enc = encryptViewonlyPassword('abc12345');
    process.env.VIEWONLY_ENC_KEY = 'autre-cle';
    expect(decryptViewonlyPassword(enc)).toBeNull();
    delete process.env.VIEWONLY_ENC_KEY;
    expect(decryptViewonlyPassword(enc.slice(0, -4) + 'AAAA')).toBeNull();
  });
});

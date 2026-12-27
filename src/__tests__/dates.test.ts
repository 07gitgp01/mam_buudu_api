import { dateEnFrancais } from '../lib/dates';

describe('dateEnFrancais', () => {
  it.each([
    ['2010-01-02', 'le 2 janvier 2010'],
    ['1960-08-01', 'le 1er août 1960'],
    ['1955-03', 'en mars 1955'],
    ['1950', 'en 1950'],
  ])('%s → %s', (date, attendu) => expect(dateEnFrancais(date)).toBe(attendu));
});

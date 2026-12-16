import assert from 'node:assert';
import { str2regex } from './str2regex';

describe('lib/str2regex => ', () => {
    it('should replace wildcards', () => {
        assert.strictEqual(str2regex('*').toString(), '/.*/');
    });
    it('should replace dots', () => {
        assert.strictEqual(str2regex('.').toString(), '/\\./');
    });
    it('should replace combined patterns', () => {
        assert.strictEqual(str2regex('*.*').toString(), '/.*\\..*/');
    });
});

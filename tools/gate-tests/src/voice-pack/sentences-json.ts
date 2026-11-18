// Prints the 15 test sentences (both languages) as JSON, for audio tools.
import { testSentences } from './items.js';
console.log(JSON.stringify({ ary: testSentences('ary'), fr: testSentences('fr') }));

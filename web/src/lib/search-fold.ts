// The server's search rules (database 0721), shared from the contract so the in-memory fixture servers and the test
// transport answer as the real lists do (GA-05 / GA-06). The API parity test checks the contract copy against SQL.
export { partnerMatches, phoneDigits, searchFold, searchMatch, searchWords } from '@erp/contract';

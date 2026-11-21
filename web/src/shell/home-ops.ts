// Lazy-loaded contract ops for HomeGrid (company name + permission-gated key figures).
// Keeping these in a dynamic import keeps @erp/contract schemas out of the first-load JS bundle.
export { accountingDashboard, activitiesMySummary, meCompany } from '@erp/contract';

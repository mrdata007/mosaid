# Mosaid Release Bar — Load Test Report

- Tested checkout `f391f3e8ad6721c849d4f27d0e1d615c34cdc3fd` on 2026-12-07T15:19:50.772Z.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **600.8 s** (target 600 s)
- **Total HTTP operations:** **58,808** (97.88 ops/s)
- **Total errors:** **0**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 911 | 0 | 178.9 | ≤ 3,000 ms, zero errors | PASS |
| `flow:invoice_create_and_post` | 4218 | 0 | 78.7 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 3298 | 0 | 873.8 | ≤ 3,000 ms, zero errors | PASS |
| `orders.aggregate` | 3298 | 0 | 873.6 | ≤ 3,000 ms, zero errors | PASS |
| `stock.items` | 1927 | 0 | 249.8 | zero errors | PASS |
| `items.list` | 270 | 0 | 254.3 | zero errors | PASS |
| `stock.on_hand` | 341 | 0 | 205.2 | zero errors | PASS |
| All HTTP operations | 58808 | 0 | — | zero errors | PASS |
| Composite flow errors | — | 0 | — | zero errors | PASS |

## Additional operation targets from #129

For a single exit code covering the release bar, every #129 operation target and all #130 inventory reads, run `npm run test:release-load -- --verify-issues`. Each required operation must be observed and error-free.

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `auth.login` | 911 | 0 | 143.0 | ≤ 3,000 ms, zero errors | PASS |
| `invoices.aggregate` | 3298 | 0 | 87.2 | ≤ 3,000 ms, zero errors | PASS |
| `stock.reorder` | 3298 | 0 | 138.3 | ≤ 3,000 ms, zero errors | PASS |
| `me.permissions` | 911 | 0 | 25.8 | < 200 ms, zero errors | PASS |
| `me.company` | 911 | 0 | 43.5 | < 200 ms, zero errors | PASS |

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,707 |
| Stock movements (`stock_movements`) | 23,575 | 26,264 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 6,218 |
| Sales orders (`sales_orders`) | 2,000 | 6,218 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 6,218 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 885 |
| Payments (`payments`) | 1,750 | 3,658 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:accueil_dashboard` | 3298 | 0 | 436.8 | 873.8 | 1284.0 |
| `flow:quote_to_posted_invoice` | 4218 | 0 | 131.7 | 219.4 | 386.2 |
| `flow:sign_in` | 911 | 0 | 115.7 | 178.9 | 284.5 |
| `flow:invoice_create_and_post` | 4218 | 0 | 40.3 | 78.7 | 280.9 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 3298 | 0 | 51.2 | 93.2 | 227.4 |
| `auth.login` | 911 | 0 | 91.7 | 143.0 | 250.2 |
| `checks.waiting` | 3298 | 0 | 21.3 | 86.8 | 212.7 |
| `customers.list` | 661 | 0 | 26.3 | 59.8 | 160.4 |
| `invoices.aggregate` | 3298 | 0 | 42.1 | 87.2 | 228.0 |
| `invoices.create` | 4218 | 0 | 19.8 | 40.9 | 219.7 |
| `invoices.list` | 949 | 0 | 46.2 | 89.4 | 212.0 |
| `invoices.post` | 4218 | 0 | 20.0 | 35.8 | 199.9 |
| `items.get` | 660 | 0 | 79.9 | 133.6 | 292.8 |
| `items.list` | 270 | 0 | 185.6 | 254.3 | 318.8 |
| `me.company` | 911 | 0 | 22.8 | 43.5 | 139.6 |
| `me.permissions` | 911 | 0 | 15.3 | 25.8 | 111.4 |
| `orders.aggregate` | 3298 | 0 | 436.6 | 873.6 | 1283.9 |
| `orders.get` | 4218 | 0 | 35.4 | 60.5 | 235.9 |
| `orders.list` | 945 | 0 | 475.7 | 990.5 | 1342.5 |
| `payments.list` | 284 | 0 | 28.7 | 68.3 | 124.5 |
| `payments.record` | 1908 | 0 | 20.7 | 51.0 | 206.0 |
| `purchase_orders.kpis` | 3298 | 0 | 36.0 | 87.8 | 214.7 |
| `quotes.accept` | 4218 | 0 | 14.4 | 23.1 | 153.0 |
| `quotes.create` | 4218 | 0 | 22.0 | 54.1 | 187.0 |
| `quotes.list` | 547 | 0 | 47.7 | 97.0 | 208.0 |
| `quotes.send` | 4218 | 0 | 13.0 | 28.5 | 115.0 |
| `receipts.draft` | 285 | 0 | 14.6 | 41.1 | 116.2 |
| `receipts.post` | 285 | 0 | 18.6 | 28.3 | 148.6 |
| `receipts.update` | 285 | 0 | 15.8 | 31.6 | 224.0 |
| `stock.items` | 1927 | 0 | 180.9 | 249.8 | 405.8 |
| `stock.on_hand` | 341 | 0 | 94.0 | 205.2 | 310.7 |
| `stock.post` | 860 | 0 | 14.9 | 38.7 | 170.4 |
| `stock.reorder` | 3298 | 0 | 78.9 | 138.3 | 266.3 |
| `stock.transfer` | 772 | 0 | 15.0 | 41.8 | 129.9 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `orders.list` | 945 | 0 | 475.7 | 990.5 | 1342.5 |
| 2 | `orders.aggregate` | 3298 | 0 | 436.6 | 873.6 | 1283.9 |
| 3 | `items.list` | 270 | 0 | 185.6 | 254.3 | 318.8 |
| 4 | `stock.items` | 1927 | 0 | 180.9 | 249.8 | 405.8 |
| 5 | `stock.on_hand` | 341 | 0 | 94.0 | 205.2 | 310.7 |
| 6 | `auth.login` | 911 | 0 | 91.7 | 143.0 | 250.2 |
| 7 | `stock.reorder` | 3298 | 0 | 78.9 | 138.3 | 266.3 |
| 8 | `items.get` | 660 | 0 | 79.9 | 133.6 | 292.8 |
| 9 | `quotes.list` | 547 | 0 | 47.7 | 97.0 | 208.0 |
| 10 | `accounting.dashboard` | 3298 | 0 | 51.2 | 93.2 | 227.4 |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **5.47 ms** | Execution Time: **586.29 ms**

```text
Result  (cost=6329.77..6330.03 rows=1 width=101) (actual time=584.804..584.850 rows=1 loops=1)
  Buffers: shared hit=339859 read=113
  CTE picked
    ->  Result  (cost=2169.43..3637.05 rows=1046 width=24) (actual time=36.529..47.011 rows=12435 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=13730 read=5
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.105..0.106 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.772..0.772 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.102..0.103 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.675..0.675 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=2169.43..3637.05 rows=1046 width=24) (actual time=36.128..45.692 rows=12435 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=13722 read=5
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.54..1451.67 rows=6277 width=40) (actual time=0.884..8.530 rows=12435 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=12511
                ->  Hash  (cost=2154.06..2154.06 rows=1063 width=16) (actual time=35.240..35.241 rows=6218 loops=1)
                      Buckets: 8192 (originally 2048)  Batches: 1 (originally 1)  Memory Usage: 356kB
                      Buffers: shared hit=1211 read=5
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..2154.06 rows=1063 width=16) (actual time=1.011..34.394 rows=6218 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=1211 read=5
  CTE base
    ->  Result  (cost=1724.78..2266.26 rows=532 width=184) (actual time=528.742..567.035 rows=6218 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=338522 read=6
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.081..0.081 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.766..0.767 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.083..0.083 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.652..0.652 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Left Join  (cost=1723.74..2263.89 rows=532 width=154) (actual time=528.367..565.545 rows=6218 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=338514 read=6
                ->  Hash Join  (cost=16.97..552.94 rows=1595 width=128) (actual time=2.799..5.983 rows=6218 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=1272
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..527.41 rows=3190 width=128) (actual time=0.884..3.005 rows=6218 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=1155
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=1.909..1.910 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=117
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=0.759..1.897 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=117
                ->  Hash  (cost=1703.76..1703.76 rows=200 width=58) (actual time=525.385..525.408 rows=6218 loops=1)
                      Buckets: 8192 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 453kB
                      Buffers: shared hit=337242 read=6
                      ->  Subquery Scan on p_1  (cost=1698.26..1703.76 rows=200 width=58) (actual time=521.735..524.570 rows=6218 loops=1)
                            Buffers: shared hit=337242 read=6
                            ->  HashAggregate  (cost=1698.26..1701.76 rows=200 width=58) (actual time=521.734..524.069 rows=6218 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 4577kB
                                  Buffers: shared hit=337242 read=6
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..20.92 rows=1046 width=16) (actual time=0.001..13.131 rows=12435 loops=1)
                                          Buffers: shared hit=12492
                                  ->  Hash Join  (cost=1222.33..1428.92 rows=5230 width=152) (actual time=508.684..512.470 rows=12435 loops=1)
                                        Hash Cond: (p_2.id = f.order_line_id)
                                        Buffers: shared hit=337242 read=6
... (146 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **2.72 ms** | Execution Time: **443.29 ms**

```text
Result  (cost=8350.94..8351.20 rows=1 width=69) (actual time=441.879..441.938 rows=1 loops=1)
  Buffers: shared hit=84142, temp read=8 written=31
  CTE customers
    ->  Result  (cost=0.77..16.90 rows=25 width=32) (actual time=0.877..1.936 rows=50 loops=1)
          One-Time Filter: ($0 = app.current_company_id())
          Buffers: shared hit=121
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.076..0.077 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.636..0.637 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Seq Scan on customers  (cost=0.77..16.90 rows=25 width=32) (actual time=0.719..1.770 rows=50 loops=1)
                Filter: ($1 AND (company_id = app.current_company_id()))
                Buffers: shared hit=117
  CTE orders
    ->  Result  (cost=2.12..984.91 rows=519 width=112) (actual time=2.880..38.040 rows=6080 loops=1)
          One-Time Filter: ($3 = app.current_company_id())
          Buffers: shared hit=1280
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.082..0.082 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.589..0.590 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=1.60..984.39 rows=519 width=112) (actual time=2.718..37.166 rows=6080 loops=1)
                Hash Cond: (o.customer_id = c.id)
                Join Filter: app._order_list_match((o.status)::text, o.created_by, o.year, o.number, c.name, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true)
                Buffers: shared hit=1276
                ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..559.31 rows=3113 width=104) (actual time=0.683..3.067 rows=6080 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($4 AND (order_date >= '2026-01-01'::date) AND (order_date <= '2026-12-07'::date))
                      Rows Removed by Filter: 138
                      Buffers: shared hit=1155
                ->  Hash  (cost=0.50..0.50 rows=25 width=48) (actual time=1.959..1.960 rows=50 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 12kB
                      Buffers: shared hit=121
                      ->  CTE Scan on customers c  (cost=0.00..0.50 rows=25 width=48) (actual time=0.878..1.949 rows=50 loops=1)
                            Buffers: shared hit=121
  CTE policies
    ->  Result  (cost=0.80..1382.17 rows=13000 width=22) (actual time=0.486..4.139 rows=13000 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.282..0.283 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items  (cost=0.80..1382.17 rows=13000 width=22) (actual time=0.104..2.018 rows=13000 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Buffers: shared hit=454
  CTE picked
    ->  Result  (cost=1555.56..1880.29 rows=1279 width=92) (actual time=52.548..63.185 rows=12159 loops=1)
          One-Time Filter: ($8 = app.current_company_id())
          Buffers: shared hit=14109
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.094..0.095 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.639..0.639 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Right Join  (cost=1555.04..1876.58 rows=1279 width=102) (actual time=52.368..61.918 rows=12159 loops=1)
                Hash Cond: (it.id = l.item_id)
                Buffers: shared hit=14105
                ->  CTE Scan on policies it  (cost=0.00..260.00 rows=13000 width=48) (actual time=0.487..6.060 rows=13000 loops=1)
                      Buffers: shared hit=458
                ->  Hash  (cost=1548.30..1548.30 rows=519 width=70) (actual time=51.817..51.820 rows=12159 loops=1)
                      Buckets: 16384 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 1363kB
                      Buffers: shared hit=13647
                      ->  Hash Join  (cost=1530.13..1548.30 rows=519 width=70) (actual time=9.232..49.672 rows=12159 loops=1)
                            Hash Cond: (o_1.id = l.sales_order_id)
                            Buffers: shared hit=13647
                            ->  CTE Scan on orders o_1  (cost=0.00..10.38 rows=519 width=20) (actual time=0.000..37.369 rows=6080 loops=1)
                                  Buffers: shared hit=1136
                            ->  Hash  (cost=1451.67..1451.67 rows=6277 width=66) (actual time=9.219..9.220 rows=12435 loops=1)
                                  Buckets: 16384 (originally 8192)  Batches: 1 (originally 1)  Memory Usage: 1319kB
                                  Buffers: shared hit=12511
                                  ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.54..1451.67 rows=6277 width=66) (actual time=0.732..7.448 rows=12435 loops=1)
                                        Index Cond: (company_id = app.current_company_id())
                                        Filter: $9
                                        Buffers: shared hit=12511
  CTE documents
... (217 more plan lines omitted)
```

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **1.87 ms** | Execution Time: **88.20 ms**

```text
Sort  (cost=9259.56..9292.06 rows=13000 width=241) (actual time=86.710..87.503 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=33902 read=39
  CTE usable
    ->  GroupAggregate  (cost=2.34..1657.51 rows=5 width=48) (actual time=2.829..23.036 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19957 read=5
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.749..0.749 rows=1 loops=1)
                  Buffers: shared hit=32 read=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.074..0.075 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.852..0.852 rows=1 loops=1)
                  Buffers: shared hit=38 read=3
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.078..0.079 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.733..0.733 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=1.04..1656.12 rows=5 width=21) (actual time=2.816..16.829 rows=19707 loops=1)
                One-Time Filter: ($0 AND ($3 = app.current_company_id()) AND ($1 = app.current_company_id()))
                Buffers: shared hit=19957 read=5
                ->  Nested Loop  (cost=1.04..1656.12 rows=5 width=21) (actual time=1.763..14.296 rows=19707 loops=1)
                      Join Filter: (l.location_id = loc.id)
                      Rows Removed by Join Filter: 6707
                      Buffers: shared hit=19917 read=3
                      ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1653.20 rows=20 width=37) (actual time=0.948..8.871 rows=19707 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: (location_id <> ALL ($2))
                            Buffers: shared hit=19894 read=3
                      ->  Materialize  (cost=0.00..2.12 rows=1 width=16) (actual time=0.000..0.000 rows=1 loops=19707)
                            Buffers: shared hit=23
                            ->  Seq Scan on locations loc  (cost=0.00..2.11 rows=1 width=16) (actual time=0.812..0.836 rows=2 loops=1)
                                  Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                                  Buffers: shared hit=23
  CTE mode
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=1.145..1.145 rows=1 loops=1)
          Buffers: shared hit=223 read=34
  InitPlan 8 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.657..0.657 rows=1 loops=1)
          Buffers: shared hit=15
  InitPlan 9 (returns $8)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.585..0.586 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 10 (returns $9)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.572..0.573 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 11 (returns $10)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.143..0.143 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 12 (returns $11)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.199..0.200 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 13 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.756..0.756 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 14 (returns $13)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.177..0.177 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 15 (returns $14)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.623..0.624 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 16 (returns $15)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.184..0.185 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $16)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1505.79..6710.89 rows=13000 width=241) (actual time=43.162..65.754 rows=13000 loops=1)
        One-Time Filter: ($10 = app.current_company_id())
        Buffers: shared hit=33902 read=39
        ->  Hash Left Join  (cost=1505.79..3168.39 rows=13000 width=188) (actual time=41.109..58.107 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=33855 read=39
              ->  Hash Left Join  (cost=1505.02..3133.48 rows=13000 width=200) (actual time=40.749..56.114 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=33849 read=39
... (50 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **2.34 ms** | Execution Time: **196.17 ms**

```text
CTE Scan on g  (cost=128712.39..128712.41 rows=1 width=101) (actual time=179.049..179.087 rows=1 loops=1)
  Buffers: shared hit=41524 read=6
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=38.480..38.481 rows=1 loops=1)
          Buffers: shared hit=17
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=33.778..33.798 rows=250 loops=1)
          Buffers: shared hit=20423
  CTE hid
    ->  Function Scan on ai_cost_hidden_items x  (cost=0.25..10.25 rows=1000 width=16) (actual time=0.277..0.277 rows=0 loops=1)
          Buffers: shared hit=13 read=6
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE quantities
    ->  GroupAggregate  (cost=1.06..1657.11 rows=20 width=80) (actual time=3.098..22.185 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19909
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.262..0.263 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.869..0.869 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=0.54..1653.20 rows=20 width=37) (actual time=1.332..10.522 rows=19707 loops=1)
                One-Time Filter: ($7 = app.current_company_id())
                Buffers: shared hit=19878
                ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1653.20 rows=20 width=37) (actual time=0.970..8.331 rows=19707 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: (location_id <> ALL ($8))
                      Buffers: shared hit=19874
          SubPlan 7
            ->  Result  (cost=0.77..2.88 rows=1 width=16) (actual time=1.418..1.506 rows=3 loops=1)
                  One-Time Filter: ($4 = app.current_company_id())
                  Buffers: shared hit=31
                  InitPlan 5 (returns $4)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.164..0.164 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 6 (returns $5)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.870..0.871 rows=1 loops=1)
                          Buffers: shared hit=18
                  ->  Seq Scan on locations loc  (cost=0.77..2.88 rows=1 width=16) (actual time=0.956..1.041 rows=3 loops=1)
                        Filter: ((id <> ALL ($5)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                        Rows Removed by Filter: 1
                        Buffers: shared hit=27
  CTE kept
    ->  Result  (cost=2027.39..119430.88 rows=13000 width=166) (actual time=75.399..91.385 rows=13000 loops=1)
          One-Time Filter: (($21 = app.current_company_id()) AND ($17 = app.current_company_id()))
          Buffers: shared hit=41082 read=6
          InitPlan 11 (returns $10)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=1.293..1.294 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 14 (returns $13)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.839..0.840 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 15 (returns $14)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=1.198..1.198 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 18 (returns $17)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.097..0.098 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 19 (returns $18)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.275..0.276 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 20 (returns $19)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.684..0.685 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 21 (returns $20)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.624..0.625 rows=1 loops=1)
                  Buffers: shared hit=15
          InitPlan 22 (returns $21)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.080..0.080 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=2025.31..2201.30 rows=13000 width=206) (actual time=71.191..82.360 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=40989
                ->  Hash Left Join  (cost=2022.70..2128.41 rows=13000 width=218) (actual time=71.027..80.427 rows=13000 loops=1)
                      Hash Cond: (i.id = ic.item_id)
                      Buffers: shared hit=40980
                      ->  Hash Left Join  (cost=1545.06..1616.64 rows=13000 width=205) (actual time=65.106..71.242 rows=13000 loops=1)
                            Hash Cond: (i.id = q.item_id)
... (123 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **1.50 ms** | Execution Time: **55.45 ms**

```text
Nested Loop  (cost=1874.79..1874.84 rows=1 width=101) (actual time=55.249..55.271 rows=1 loops=1)
  Buffers: shared hit=8354
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=0.925..0.926 rows=1 loops=1)
          Buffers: shared hit=17
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.160..0.161 rows=1 loops=1)
          Buffers: shared hit=2
  CTE products
    ->  Result  (cost=0.80..1577.17 rows=7222 width=74) (actual time=0.278..9.108 rows=1300 loops=1)
          One-Time Filter: ($2 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.084..0.084 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.80..1577.17 rows=7222 width=74) (actual time=0.109..8.797 rows=1300 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Filter: ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0))
                Rows Removed by Filter: 11700
                Buffers: shared hit=454
  CTE lots
    ->  Result  (cost=0.51..0.51 rows=1 width=52) (actual time=0.182..0.183 rows=0 loops=1)
          One-Time Filter: ($4 = app.current_company_id())
          Buffers: shared hit=4
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.099..0.099 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on batches b  (cost=0.51..0.51 rows=1 width=52) (actual time=0.003..0.003 rows=0 loops=1)
                Filter: (company_id = app.current_company_id())
  CTE places
    ->  Result  (cost=0.77..2.87 rows=1 width=35) (actual time=1.008..1.078 rows=4 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=31
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.100..0.101 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.746..0.747 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Seq Scan on locations loc  (cost=0.77..2.87 rows=1 width=35) (actual time=0.828..0.896 rows=4 loops=1)
                Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                Buffers: shared hit=27
  CTE units
    ->  Result  (cost=0.51..2.56 rows=4 width=20) (actual time=0.251..0.319 rows=4 loops=1)
          One-Time Filter: ($9 = app.current_company_id())
          Buffers: shared hit=13
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.078..0.079 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on units u  (cost=0.51..2.56 rows=4 width=20) (actual time=0.095..0.160 rows=4 loops=1)
                Filter: (company_id = app.current_company_id())
                Buffers: shared hit=9
  CTE base
    ->  Result  (cost=1.44..290.88 rows=1 width=249) (actual time=2.847..48.331 rows=2575 loops=1)
          One-Time Filter: ($11 = app.current_company_id())
          Buffers: shared hit=8335
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.091..0.092 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.766..0.767 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Nested Loop Left Join  (cost=0.92..290.35 rows=1 width=221) (actual time=2.659..47.645 rows=2575 loops=1)
                Join Filter: (b_1.id = l.batch_id)
                Buffers: shared hit=8329
                ->  Nested Loop  (cost=0.67..290.07 rows=1 width=185) (actual time=2.475..46.893 rows=2575 loops=1)
                      Join Filter: (l.location_id = loc_1.id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=8325
                      ->  Nested Loop  (cost=0.67..290.04 rows=1 width=149) (actual time=1.465..44.021 rows=2575 loops=1)
                            Buffers: shared hit=8294
                            ->  Nested Loop  (cost=0.67..290.01 rows=1 width=149) (actual time=1.464..43.227 rows=2575 loops=1)
                                  Buffers: shared hit=8294
                                  ->  Hash Join  (cost=0.13..173.09 rows=144 width=112) (actual time=0.605..10.084 rows=1300 loops=1)
                                        Hash Cond: (i_1.base_unit_id = u_1.id)
                                        Buffers: shared hit=471
                                        ->  CTE Scan on products i_1  (cost=0.00..144.44 rows=7222 width=96) (actual time=0.279..9.475 rows=1300 loops=1)
                                              Buffers: shared hit=458
                                        ->  Hash  (cost=0.08..0.08 rows=4 width=48) (actual time=0.322..0.323 rows=4 loops=1)
                                              Buckets: 1024  Batches: 1  Memory Usage: 9kB
... (51 more plan lines omitted)
```

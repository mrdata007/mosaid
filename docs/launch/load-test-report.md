# Mosaid Release Bar — Load Test Report

- Tested checkout `4801af2094c4846e9b4fbdfaac317191e16fc54a` on 2026-11-30T09:19:18.282Z.
- The measured product and migrations are from main `a0d78a56bec3c50ed7766ae52759459f9c64fb85`, including #170 and #186.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **604.7 s** (target 600 s)
- **Total HTTP operations:** **8,635** (14.28 ops/s)
- **Total errors:** **0**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 143 | 0 | 3071.5 | ≤ 3,000 ms, zero errors | FAIL |
| `flow:invoice_create_and_post` | 645 | 0 | 2458.9 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 451 | 0 | 2540.8 | ≤ 3,000 ms, zero errors | PASS |
| `orders.aggregate` | 451 | 0 | 2500.1 | ≤ 3,000 ms, zero errors | PASS |
| `stock.items` | 269 | 0 | 3118.8 | zero errors | PASS |
| `items.list` | 44 | 0 | 4330.7 | zero errors | PASS |
| `stock.on_hand` | 42 | 0 | 3628.7 | zero errors | PASS |
| All HTTP operations | 8635 | 0 | — | zero errors | PASS |
| Composite flow errors | — | 0 | — | zero errors | PASS |

## Additional operation targets from #129

For a single exit code covering the release bar, every #129 operation target and all #130 inventory reads, run `npm run test:release-load -- --verify-issues`. Each required operation must be observed and error-free.

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `auth.login` | 143 | 0 | 2290.3 | ≤ 3,000 ms, zero errors | PASS |
| `invoices.aggregate` | 451 | 0 | 1573.6 | ≤ 3,000 ms, zero errors | PASS |
| `stock.reorder` | 451 | 0 | 2259.0 | ≤ 3,000 ms, zero errors | PASS |
| `me.permissions` | 143 | 0 | 1057.2 | < 200 ms, zero errors | FAIL |
| `me.company` | 143 | 0 | 1267.9 | < 200 ms, zero errors | FAIL |

The command exited **1**. Sign-in exceeded the 3 000 ms release limit by **71.5 ms**. The two bootstrap reads also exceeded the separate 200 ms limits in #129. All **269 + 44 + 42 = 355** inventory reads from #130 returned successfully.

The [preceding ten-minute run on main `b04adcaf`](https://github.com/mrdata007/mosaid/blob/eeb0a0edb8a10389116409eb0836eec13a86129c/docs/launch/load-test-report.md) recorded **11,856 operations, zero errors** and sign-in p95 **2,937.7 ms**. It passed all nine release checks and missed the two bootstrap limits. The [pre-fix main baseline](https://github.com/mrdata007/mosaid/blob/beb7df172585db1ec25f55684beb4f4557abcb19/docs/launch/load-test-report.md) recorded **113 HTTP errors in 5,019 operations**.

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,441 |
| Stock movements (`stock_movements`) | 23,575 | 23,965 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 2,645 |
| Sales orders (`sales_orders`) | 2,000 | 2,645 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 2,645 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 640 |
| Payments (`payments`) | 1,750 | 2,025 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:quote_to_posted_invoice` | 645 | 0 | 3739.7 | 6773.4 | 12798.6 |
| `flow:sign_in` | 143 | 0 | 1526.2 | 3071.5 | 5650.3 |
| `flow:accueil_dashboard` | 451 | 0 | 1565.2 | 2540.8 | 5792.5 |
| `flow:invoice_create_and_post` | 645 | 0 | 1224.9 | 2458.9 | 7473.7 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 451 | 0 | 749.6 | 1614.9 | 5029.6 |
| `auth.login` | 143 | 0 | 1017.9 | 2290.3 | 3163.4 |
| `checks.waiting` | 451 | 0 | 769.1 | 1752.7 | 4531.3 |
| `customers.list` | 103 | 0 | 662.1 | 1492.6 | 2493.0 |
| `invoices.aggregate` | 451 | 0 | 691.4 | 1573.6 | 4475.4 |
| `invoices.create` | 645 | 0 | 544.3 | 1404.7 | 3870.3 |
| `invoices.list` | 158 | 0 | 726.6 | 1761.3 | 2552.1 |
| `invoices.post` | 645 | 0 | 589.5 | 1416.8 | 5384.5 |
| `items.get` | 100 | 0 | 1308.9 | 2089.1 | 3071.2 |
| `items.list` | 44 | 0 | 2474.3 | 4330.7 | 5261.3 |
| `me.company` | 143 | 0 | 443.5 | 1267.9 | 3860.2 |
| `me.permissions` | 143 | 0 | 374.4 | 1057.2 | 3453.2 |
| `orders.aggregate` | 451 | 0 | 1529.1 | 2500.1 | 5791.7 |
| `orders.get` | 645 | 0 | 727.5 | 1450.3 | 3878.0 |
| `orders.list` | 159 | 0 | 2245.9 | 3219.6 | 3818.7 |
| `payments.list` | 33 | 0 | 587.1 | 1464.3 | 2006.0 |
| `payments.record` | 275 | 0 | 629.0 | 1509.7 | 2837.2 |
| `purchase_orders.kpis` | 451 | 0 | 806.0 | 1730.6 | 4745.2 |
| `quotes.accept` | 645 | 0 | 441.3 | 1238.1 | 2775.5 |
| `quotes.create` | 645 | 0 | 598.1 | 1501.0 | 5551.3 |
| `quotes.list` | 90 | 0 | 761.7 | 1514.9 | 2880.1 |
| `quotes.send` | 645 | 0 | 431.4 | 1333.1 | 5015.7 |
| `receipts.draft` | 40 | 0 | 531.0 | 1282.6 | 2014.9 |
| `receipts.post` | 40 | 0 | 502.3 | 1256.7 | 1681.2 |
| `receipts.update` | 40 | 0 | 419.8 | 1097.4 | 1459.2 |
| `stock.items` | 269 | 0 | 1983.7 | 3118.8 | 3970.0 |
| `stock.on_hand` | 42 | 0 | 1752.2 | 3628.7 | 4705.9 |
| `stock.post` | 124 | 0 | 503.4 | 1271.9 | 2402.3 |
| `stock.reorder` | 451 | 0 | 1272.0 | 2259.0 | 5241.2 |
| `stock.transfer` | 113 | 0 | 557.5 | 1307.0 | 2318.1 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 44 | 0 | 2474.3 | 4330.7 | 5261.3 |
| 2 | `stock.on_hand` | 42 | 0 | 1752.2 | 3628.7 | 4705.9 |
| 3 | `orders.list` | 159 | 0 | 2245.9 | 3219.6 | 3818.7 |
| 4 | `stock.items` | 269 | 0 | 1983.7 | 3118.8 | 3970.0 |
| 5 | `orders.aggregate` | 451 | 0 | 1529.1 | 2500.1 | 5791.7 |
| 6 | `auth.login` | 143 | 0 | 1017.9 | 2290.3 | 3163.4 |
| 7 | `stock.reorder` | 451 | 0 | 1272.0 | 2259.0 | 5241.2 |
| 8 | `items.get` | 100 | 0 | 1308.9 | 2089.1 | 3071.2 |
| 9 | `invoices.list` | 158 | 0 | 726.6 | 1761.3 | 2552.1 |
| 10 | `checks.waiting` | 451 | 0 | 769.1 | 1752.7 | 4531.3 |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **38.18 ms** | Execution Time: **1269.77 ms**

```text
Sort  (cost=9254.09..9286.59 rows=13000 width=241) (actual time=1245.738..1248.120 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=34037
  CTE usable
    ->  GroupAggregate  (cost=2.34..1632.03 rows=5 width=48) (actual time=44.263..301.619 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19966
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=19.416..19.418 rows=1 loops=1)
                  Buffers: shared hit=290
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.550..0.552 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=7.975..7.976 rows=1 loops=1)
                  Buffers: shared hit=120
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.533..0.534 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=10.660..10.661 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=1.04..1630.64 rows=5 width=21) (actual time=44.169..210.769 rows=19441 loops=1)
                One-Time Filter: ($0 AND ($3 = app.current_company_id()) AND ($1 = app.current_company_id()))
                Buffers: shared hit=19966
                ->  Nested Loop  (cost=1.04..1630.64 rows=5 width=21) (actual time=22.468..170.405 rows=19441 loops=1)
                      Join Filter: (l.location_id = loc.id)
                      Rows Removed by Join Filter: 6441
                      Buffers: shared hit=19668
                      ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1627.72 rows=20 width=37) (actual time=11.008..136.631 rows=19441 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: (location_id <> ALL ($2))
                            Buffers: shared hit=19645
                      ->  Materialize  (cost=0.00..2.12 rows=1 width=16) (actual time=0.001..0.001 rows=1 loops=19441)
                            Buffers: shared hit=23
                            ->  Seq Scan on locations loc  (cost=0.00..2.11 rows=1 width=16) (actual time=11.318..11.444 rows=2 loops=1)
                                  Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                                  Buffers: shared hit=23
  CTE mode
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=8.053..8.055 rows=1 loops=1)
          Buffers: shared hit=216
  InitPlan 8 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=12.820..12.822 rows=1 loops=1)
          Buffers: shared hit=15
  InitPlan 9 (returns $8)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.783..14.784 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 10 (returns $9)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=29.191..29.193 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 11 (returns $10)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.463..1.464 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 12 (returns $11)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=12.498..12.499 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 13 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=27.561..27.562 rows=1 loops=1)
          Buffers: shared hit=135
  InitPlan 14 (returns $13)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.257..1.258 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 15 (returns $14)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=16.157..16.158 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 16 (returns $15)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.287..1.288 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $16)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1525.79..6730.89 rows=13000 width=241) (actual time=659.390..932.763 rows=13000 loops=1)
        One-Time Filter: ($10 = app.current_company_id())
        Buffers: shared hit=34034
        ->  Hash Left Join  (cost=1525.79..3188.39 rows=13000 width=188) (actual time=600.116..817.735 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=33987
              ->  Hash Left Join  (cost=1525.02..3153.48 rows=13000 width=200) (actual time=596.772..794.453 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=33981
... (50 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **32.26 ms** | Execution Time: **863.52 ms**

```text
Nested Loop  (cost=1869.12..1869.17 rows=1 width=101) (actual time=862.231..862.285 rows=1 loops=1)
  Buffers: shared hit=8333
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=37.549..37.551 rows=1 loops=1)
          Buffers: shared hit=17
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.908..0.912 rows=1 loops=1)
          Buffers: shared hit=2
  CTE products
    ->  Result  (cost=0.80..1577.17 rows=7222 width=74) (actual time=1.814..120.981 rows=1300 loops=1)
          One-Time Filter: ($2 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.532..0.533 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.80..1577.17 rows=7222 width=74) (actual time=0.656..118.710 rows=1300 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Filter: ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0))
                Rows Removed by Filter: 11700
                Buffers: shared hit=454
  CTE lots
    ->  Result  (cost=0.51..0.51 rows=1 width=52) (actual time=1.326..1.329 rows=0 loops=1)
          One-Time Filter: ($4 = app.current_company_id())
          Buffers: shared hit=4
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.720..0.722 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on batches b  (cost=0.51..0.51 rows=1 width=52) (actual time=0.011..0.012 rows=0 loops=1)
                Filter: (company_id = app.current_company_id())
  CTE places
    ->  Result  (cost=0.77..2.87 rows=1 width=35) (actual time=22.827..23.248 rows=4 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=31
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.696..0.697 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=20.342..20.344 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Seq Scan on locations loc  (cost=0.77..2.87 rows=1 width=35) (actual time=21.574..21.987 rows=4 loops=1)
                Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                Buffers: shared hit=27
  CTE units
    ->  Result  (cost=0.51..2.56 rows=4 width=20) (actual time=1.711..2.116 rows=4 loops=1)
          One-Time Filter: ($9 = app.current_company_id())
          Buffers: shared hit=13
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.584..0.585 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on units u  (cost=0.51..2.56 rows=4 width=20) (actual time=0.603..1.002 rows=4 loops=1)
                Filter: (company_id = app.current_company_id())
                Buffers: shared hit=9
  CTE base
    ->  Result  (cost=1.44..285.20 rows=1 width=249) (actual time=60.938..746.220 rows=2575 loops=1)
          One-Time Filter: ($11 = app.current_company_id())
          Buffers: shared hit=8308
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=11.170..11.171 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=20.103..20.105 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Nested Loop Left Join  (cost=0.92..284.68 rows=1 width=221) (actual time=48.937..727.691 rows=2575 loops=1)
                Join Filter: (b_1.id = l.batch_id)
                Buffers: shared hit=8302
                ->  Nested Loop  (cost=0.67..284.39 rows=1 width=185) (actual time=47.601..722.743 rows=2575 loops=1)
                      Join Filter: (l.location_id = loc_1.id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=8298
                      ->  Nested Loop  (cost=0.67..284.36 rows=1 width=149) (actual time=24.761..688.974 rows=2575 loops=1)
                            Buffers: shared hit=8267
                            ->  Nested Loop  (cost=0.67..284.33 rows=1 width=149) (actual time=24.754..661.598 rows=2575 loops=1)
                                  Buffers: shared hit=8267
                                  ->  Hash Join  (cost=0.13..173.09 rows=144 width=112) (actual time=4.009..130.782 rows=1300 loops=1)
                                        Hash Cond: (i_1.base_unit_id = u_1.id)
                                        Buffers: shared hit=471
                                        ->  CTE Scan on products i_1  (cost=0.00..144.44 rows=7222 width=96) (actual time=1.820..125.826 rows=1300 loops=1)
                                              Buffers: shared hit=458
                                        ->  Hash  (cost=0.08..0.08 rows=4 width=48) (actual time=2.140..2.142 rows=4 loops=1)
                                              Buckets: 1024  Batches: 1  Memory Usage: 9kB
... (56 more plan lines omitted)
```

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **43.60 ms** | Execution Time: **1476.70 ms**

```text
Result  (cost=2909.90..2910.16 rows=1 width=101) (actual time=1474.625..1474.821 rows=1 loops=1)
  Buffers: shared hit=130390
  CTE picked
    ->  Result  (cost=916.98..1540.85 rows=449 width=24) (actual time=150.534..171.578 rows=5290 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=5607
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.666..0.668 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.066..5.068 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.750..0.751 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.900..4.902 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=916.98..1540.85 rows=449 width=24) (actual time=148.044..167.225 rows=5290 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=5599
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..617.31 rows=2696 width=40) (actual time=17.012..29.961 rows=5290 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=5308
                ->  Hash  (cost=909.47..909.47 rows=435 width=16) (actual time=131.008..131.013 rows=2645 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 156kB
                      Buffers: shared hit=291
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..909.47 rows=435 width=16) (actual time=6.590..121.010 rows=2645 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=291
  CTE base
    ->  Result  (cost=928.00..1177.10 rows=218 width=184) (actual time=1230.050..1396.031 rows=2645 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=129458
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.483..0.485 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.679..14.681 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.491..0.493 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.222..4.224 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Left Join  (cost=926.96..1175.52 rows=218 width=154) (actual time=1228.064..1391.687 rows=2645 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=129450
                ->  Hash Join  (cost=16.97..263.81 rows=653 width=128) (actual time=35.140..42.436 rows=2645 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=389
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..243.66 rows=1306 width=128) (actual time=15.530..20.312 rows=2645 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=272
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=19.574..19.577 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=117
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=4.801..19.499 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=117
                ->  Hash  (cost=906.98..906.98 rows=200 width=58) (actual time=1192.344..1192.395 rows=2645 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 198kB
                      Buffers: shared hit=129061
                      ->  Subquery Scan on p_1  (cost=901.48..906.98 rows=200 width=58) (actual time=1178.071..1183.668 rows=2645 loops=1)
                            Buffers: shared hit=129061
                            ->  HashAggregate  (cost=901.48..904.98 rows=200 width=58) (actual time=1178.067..1182.736 rows=2645 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 2177kB
                                  Buffers: shared hit=129061
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..8.98 rows=449 width=16) (actual time=0.004..1.373 rows=5290 loops=1)
                                  ->  Hash Join  (cost=691.98..785.87 rows=2245 width=152) (actual time=1110.205..1121.998 rows=5290 loops=1)
                                        Hash Cond: (f.order_line_id = p_2.id)
                                        Buffers: shared hit=129061
                                        ->  Hash Left Join  (cost=677.39..690.07 rows=1000 width=160) (actual time=927.587..932.563 rows=5290 loops=1)
... (141 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **22.29 ms** | Execution Time: **1601.68 ms**

```text
CTE Scan on g  (cost=11676.67..11676.69 rows=1 width=101) (actual time=1590.108..1590.180 rows=1 loops=1)
  Buffers: shared hit=40844
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=4.597..4.599 rows=1 loops=1)
          Buffers: shared hit=17
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=317.383..317.474 rows=250 loops=1)
          Buffers: shared hit=20087
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE quantities
    ->  GroupAggregate  (cost=1.06..1631.63 rows=20 width=80) (actual time=24.901..295.982 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19578
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.913..0.914 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=16.094..16.096 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=0.54..1627.72 rows=20 width=37) (actual time=18.460..166.021 rows=19441 loops=1)
                One-Time Filter: ($6 = app.current_company_id())
                Buffers: shared hit=19547
                ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1627.72 rows=20 width=37) (actual time=16.892..134.762 rows=19441 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: (location_id <> ALL ($7))
                      Buffers: shared hit=19543
          SubPlan 6
            ->  Result  (cost=0.77..2.88 rows=1 width=16) (actual time=6.078..6.369 rows=3 loops=1)
                  One-Time Filter: ($3 = app.current_company_id())
                  Buffers: shared hit=31
                  InitPlan 4 (returns $3)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.488..0.489 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $4)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.671..4.672 rows=1 loops=1)
                          Buffers: shared hit=18
                  ->  Seq Scan on locations loc  (cost=0.77..2.88 rows=1 width=16) (actual time=5.147..5.432 rows=3 loops=1)
                        Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                        Rows Removed by Filter: 1
                        Buffers: shared hit=27
  CTE kept
    ->  Result  (cost=2027.39..2430.88 rows=13000 width=166) (actual time=877.681..1025.678 rows=13000 loops=1)
          One-Time Filter: (($16 = app.current_company_id()) AND ($12 = app.current_company_id()))
          Buffers: shared hit=40402
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=19.540..19.542 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 11 (returns $10)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.488..3.490 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=19.535..19.537 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.460..0.461 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 14 (returns $13)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.966..0.967 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 15 (returns $14)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.415..14.416 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 16 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.688..14.690 rows=1 loops=1)
                  Buffers: shared hit=15
          InitPlan 17 (returns $16)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.413..0.414 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=2025.31..2201.30 rows=13000 width=206) (actual time=822.381..942.702 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=40322
                ->  Hash Left Join  (cost=2022.70..2128.41 rows=13000 width=218) (actual time=821.527..929.827 rows=13000 loops=1)
                      Hash Cond: (i.id = ic.item_id)
                      Buffers: shared hit=40313
                      ->  Hash Left Join  (cost=1545.06..1616.64 rows=13000 width=205) (actual time=750.936..829.547 rows=13000 loops=1)
                            Hash Cond: (i.id = q.item_id)
                            Buffers: shared hit=40119
                            ->  Hash Right Join  (cost=1544.41..1567.04 rows=13000 width=141) (actual time=383.567..433.197 rows=13000 loops=1)
                                  Hash Cond: (low.item_id = i.id)
... (111 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **35.42 ms** | Execution Time: **852.96 ms**

```text
Result  (cost=4942.93..4943.19 rows=1 width=69) (actual time=839.133..839.306 rows=1 loops=1)
  Buffers: shared hit=17213
  CTE customers
    ->  Result  (cost=0.77..16.90 rows=25 width=32) (actual time=13.816..27.762 rows=50 loops=1)
          One-Time Filter: ($0 = app.current_company_id())
          Buffers: shared hit=121
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.400..0.402 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=12.550..12.552 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Seq Scan on customers  (cost=0.77..16.90 rows=25 width=32) (actual time=13.027..26.932 rows=50 loops=1)
                Filter: ($1 AND (company_id = app.current_company_id()))
                Buffers: shared hit=117
  CTE orders
    ->  Result  (cost=2.12..435.70 rows=217 width=112) (actual time=33.045..181.701 rows=2639 loops=1)
          One-Time Filter: ($3 = app.current_company_id())
          Buffers: shared hit=397
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.517..0.519 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.247..3.250 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=1.59..435.18 rows=217 width=112) (actual time=32.102..178.654 rows=2639 loops=1)
                Hash Cond: (o.customer_id = c.id)
                Join Filter: app._order_list_match((o.status)::text, o.created_by, o.year, o.number, c.name, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true)
                Buffers: shared hit=393
                ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..256.71 rows=1302 width=104) (actual time=3.871..13.864 rows=2639 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($4 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-30'::date))
                      Rows Removed by Filter: 6
                      Buffers: shared hit=272
                ->  Hash  (cost=0.50..0.50 rows=25 width=48) (actual time=27.885..27.890 rows=50 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 12kB
                      Buffers: shared hit=121
                      ->  CTE Scan on customers c  (cost=0.00..0.50 rows=25 width=48) (actual time=13.821..27.829 rows=50 loops=1)
                            Buffers: shared hit=121
  CTE policies
    ->  Result  (cost=0.80..1382.17 rows=13000 width=22) (actual time=2.857..29.465 rows=13000 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.178..1.179 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items  (cost=0.80..1382.17 rows=13000 width=22) (actual time=0.928..9.856 rows=13000 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Buffers: shared hit=454
  CTE picked
    ->  Result  (cost=662.09..978.96 rows=649 width=92) (actual time=222.899..297.637 rows=5278 loops=1)
          One-Time Filter: ($8 = app.current_company_id())
          Buffers: shared hit=6023
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.499..0.501 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.952..3.954 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Right Join  (cost=661.57..976.81 rows=649 width=102) (actual time=221.988..294.366 rows=5278 loops=1)
                Hash Cond: (it.id = l.item_id)
                Buffers: shared hit=6019
                ->  CTE Scan on policies it  (cost=0.00..260.00 rows=13000 width=48) (actual time=2.863..47.437 rows=13000 loops=1)
                      Buffers: shared hit=458
                ->  Hash  (cost=658.61..658.61 rows=217 width=70) (actual time=218.805..218.813 rows=5278 loops=1)
                      Buckets: 8192 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 601kB
                      Buffers: shared hit=5561
                      ->  Hash Join  (cost=651.01..658.61 rows=217 width=70) (actual time=35.362..213.309 rows=5278 loops=1)
                            Hash Cond: (o_1.id = l.sales_order_id)
                            Buffers: shared hit=5561
                            ->  CTE Scan on orders o_1  (cost=0.00..4.34 rows=217 width=20) (actual time=0.003..160.824 rows=2639 loops=1)
                                  Buffers: shared hit=253
                            ->  Hash  (cost=617.31..617.31 rows=2696 width=66) (actual time=35.339..35.342 rows=5290 loops=1)
                                  Buckets: 8192 (originally 4096)  Batches: 1 (originally 1)  Memory Usage: 571kB
                                  Buffers: shared hit=5308
                                  ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..617.31 rows=2696 width=66) (actual time=4.401..32.188 rows=5290 loops=1)
                                        Index Cond: (company_id = app.current_company_id())
                                        Filter: $9
                                        Buffers: shared hit=5308
  CTE documents
... (223 more plan lines omitted)
```

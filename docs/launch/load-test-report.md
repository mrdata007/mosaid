# Mosaid Release Bar — Load Test Report

- Tested checkout `a0b01075cbe701a17e88461302c67f40a377c315` on 2026-11-30T09:02:09.501Z.
- The measured product and migrations are from main `b04adcafaf5658320350d3a3ac3b0e4b23f9815f`, including #170.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **603.7 s** (target 600 s)
- **Total HTTP operations:** **11,856** (19.64 ops/s)
- **Total errors:** **0**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 192 | 0 | 2937.7 | ≤ 3,000 ms, zero errors | PASS |
| `flow:invoice_create_and_post` | 852 | 0 | 2297.0 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 653 | 0 | 2372.6 | ≤ 3,000 ms, zero errors | PASS |
| `orders.aggregate` | 653 | 0 | 2366.1 | ≤ 3,000 ms, zero errors | PASS |
| `stock.items` | 388 | 0 | 2778.1 | zero errors | PASS |
| `items.list` | 55 | 0 | 3688.8 | zero errors | PASS |
| `stock.on_hand` | 59 | 0 | 3055.5 | zero errors | PASS |
| All HTTP operations | 11856 | 0 | — | zero errors | PASS |
| Composite flow errors | — | 0 | — | zero errors | PASS |

## Additional operation targets from #129

For a single exit code covering the release bar, every #129 operation target and all #130 inventory reads, run `npm run test:release-load -- --verify-issues`. Each required operation must be observed and error-free.

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `auth.login` | 192 | 0 | 2013.2 | ≤ 3,000 ms, zero errors | PASS |
| `invoices.aggregate` | 653 | 0 | 1314.9 | ≤ 3,000 ms, zero errors | PASS |
| `stock.reorder` | 653 | 0 | 2048.3 | ≤ 3,000 ms, zero errors | PASS |
| `me.permissions` | 192 | 0 | 1080.8 | < 200 ms, zero errors | FAIL |
| `me.company` | 192 | 0 | 1188.7 | < 200 ms, zero errors | FAIL |

The strict run exited **1** on the two bootstrap reads. All nine release checks passed. The three inventory reads from #130 completed **388 + 55 + 59 = 502 calls** with zero errors. The [pre-fix main run](https://github.com/mrdata007/mosaid/blob/beb7df172585db1ec25f55684beb4f4557abcb19/docs/launch/load-test-report.md) had **113 HTTP errors in 5,019 operations**. The [previous post-fix run](https://github.com/mrdata007/mosaid/blob/91c5cd1d28e40a28482de5e5299a079a8157b549/docs/launch/load-test-report.md) had **zero HTTP errors in 9,680 operations**.

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,455 |
| Stock movements (`stock_movements`) | 23,575 | 24,108 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 2,852 |
| Sales orders (`sales_orders`) | 2,000 | 2,852 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 2,852 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 661 |
| Payments (`payments`) | 1,750 | 2,133 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:quote_to_posted_invoice` | 852 | 0 | 2131.0 | 5882.4 | 9279.1 |
| `flow:sign_in` | 192 | 0 | 1062.8 | 2937.7 | 5067.6 |
| `flow:accueil_dashboard` | 653 | 0 | 1123.8 | 2372.6 | 3617.2 |
| `flow:invoice_create_and_post` | 852 | 0 | 696.5 | 2297.0 | 5151.9 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 653 | 0 | 506.7 | 1310.6 | 2395.3 |
| `auth.login` | 192 | 0 | 757.1 | 2013.2 | 3795.5 |
| `checks.waiting` | 653 | 0 | 482.3 | 1469.8 | 3337.6 |
| `customers.list` | 143 | 0 | 377.4 | 1252.5 | 2065.7 |
| `invoices.aggregate` | 653 | 0 | 473.7 | 1314.9 | 2519.0 |
| `invoices.create` | 852 | 0 | 338.0 | 1185.0 | 3808.2 |
| `invoices.list` | 198 | 0 | 448.6 | 1433.1 | 2535.1 |
| `invoices.post` | 852 | 0 | 350.1 | 1262.4 | 2526.8 |
| `items.get` | 139 | 0 | 847.1 | 1899.5 | 2723.1 |
| `items.list` | 55 | 0 | 1579.2 | 3688.8 | 5442.8 |
| `me.company` | 192 | 0 | 252.3 | 1188.7 | 2071.3 |
| `me.permissions` | 192 | 0 | 214.6 | 1080.8 | 1845.4 |
| `orders.aggregate` | 653 | 0 | 1083.9 | 2366.1 | 3477.8 |
| `orders.get` | 852 | 0 | 468.4 | 1322.4 | 2729.0 |
| `orders.list` | 214 | 0 | 1522.4 | 3493.2 | 4559.7 |
| `payments.list` | 49 | 0 | 406.7 | 1324.8 | 1525.0 |
| `payments.record` | 383 | 0 | 380.1 | 1421.3 | 2429.1 |
| `purchase_orders.kpis` | 653 | 0 | 539.8 | 1492.4 | 2538.2 |
| `quotes.accept` | 852 | 0 | 230.0 | 1037.0 | 2491.5 |
| `quotes.create` | 852 | 0 | 362.4 | 1236.6 | 2297.8 |
| `quotes.list` | 121 | 0 | 454.9 | 1175.1 | 2044.2 |
| `quotes.send` | 852 | 0 | 247.2 | 1080.2 | 3131.5 |
| `receipts.draft` | 61 | 0 | 340.0 | 1432.9 | 1863.4 |
| `receipts.post` | 61 | 0 | 320.2 | 1205.0 | 1240.2 |
| `receipts.update` | 61 | 0 | 270.4 | 998.7 | 2409.8 |
| `stock.items` | 388 | 0 | 1395.4 | 2778.1 | 3907.6 |
| `stock.on_hand` | 59 | 0 | 1171.2 | 3055.5 | 3875.9 |
| `stock.post` | 164 | 0 | 341.7 | 1095.0 | 2313.6 |
| `stock.reorder` | 653 | 0 | 883.5 | 2048.3 | 3610.4 |
| `stock.transfer` | 154 | 0 | 351.7 | 1307.7 | 2332.9 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 55 | 0 | 1579.2 | 3688.8 | 5442.8 |
| 2 | `orders.list` | 214 | 0 | 1522.4 | 3493.2 | 4559.7 |
| 3 | `stock.on_hand` | 59 | 0 | 1171.2 | 3055.5 | 3875.9 |
| 4 | `stock.items` | 388 | 0 | 1395.4 | 2778.1 | 3907.6 |
| 5 | `orders.aggregate` | 653 | 0 | 1083.9 | 2366.1 | 3477.8 |
| 6 | `stock.reorder` | 653 | 0 | 883.5 | 2048.3 | 3610.4 |
| 7 | `auth.login` | 192 | 0 | 757.1 | 2013.2 | 3795.5 |
| 8 | `items.get` | 139 | 0 | 847.1 | 1899.5 | 2723.1 |
| 9 | `purchase_orders.kpis` | 653 | 0 | 539.8 | 1492.4 | 2538.2 |
| 10 | `checks.waiting` | 653 | 0 | 482.3 | 1469.8 | 3337.6 |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **30.12 ms** | Execution Time: **1466.77 ms**

```text
Sort  (cost=9236.53..9269.03 rows=13000 width=241) (actual time=1439.972..1443.142 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=34031
  CTE usable
    ->  GroupAggregate  (cost=2.34..1622.48 rows=5 width=48) (actual time=79.754..352.225 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19990
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=32.860..32.863 rows=1 loops=1)
                  Buffers: shared hit=290
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=10.836..10.837 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=13.070..13.071 rows=1 loops=1)
                  Buffers: shared hit=120
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.677..0.679 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=7.795..7.796 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=1.04..1621.09 rows=5 width=21) (actual time=79.537..279.189 rows=19455 loops=1)
                One-Time Filter: ($0 AND ($3 = app.current_company_id()) AND ($1 = app.current_company_id()))
                Buffers: shared hit=19990
                ->  Nested Loop  (cost=1.04..1621.09 rows=5 width=21) (actual time=33.290..224.032 rows=19455 loops=1)
                      Join Filter: (l.location_id = loc.id)
                      Rows Removed by Join Filter: 6455
                      Buffers: shared hit=19692
                      ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1618.17 rows=20 width=37) (actual time=13.959..175.438 rows=19455 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: (location_id <> ALL ($2))
                            Buffers: shared hit=19669
                      ->  Materialize  (cost=0.00..2.12 rows=1 width=16) (actual time=0.001..0.001 rows=1 loops=19455)
                            Buffers: shared hit=23
                            ->  Seq Scan on locations loc  (cost=0.00..2.11 rows=1 width=16) (actual time=19.133..19.315 rows=2 loops=1)
                                  Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                                  Buffers: shared hit=23
  CTE mode
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=28.893..28.895 rows=1 loops=1)
          Buffers: shared hit=214
  InitPlan 8 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=32.316..32.319 rows=1 loops=1)
          Buffers: shared hit=15
  InitPlan 9 (returns $8)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.302..4.304 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 10 (returns $9)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=13.456..13.458 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 11 (returns $10)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=2.835..2.836 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 12 (returns $11)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.210..1.211 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 13 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=18.378..18.380 rows=1 loops=1)
          Buffers: shared hit=135
  InitPlan 14 (returns $13)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.422..1.423 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 15 (returns $14)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=18.830..18.831 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 16 (returns $15)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.380..1.380 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $16)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1517.79..6722.89 rows=13000 width=241) (actual time=779.492..1028.768 rows=13000 loops=1)
        One-Time Filter: ($10 = app.current_company_id())
        Buffers: shared hit=34028
        ->  Hash Left Join  (cost=1517.79..3180.39 rows=13000 width=188) (actual time=725.219..906.467 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=33981
              ->  Hash Left Join  (cost=1517.02..3145.48 rows=13000 width=200) (actual time=721.962..888.895 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=33975
... (50 more plan lines omitted)
```

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **44.48 ms** | Execution Time: **1852.57 ms**

```text
Result  (cost=3201.60..3201.86 rows=1 width=101) (actual time=1849.762..1849.932 rows=1 loops=1)
  Buffers: shared hit=139778
  CTE picked
    ->  Result  (cost=1043.39..1716.87 rows=490 width=24) (actual time=227.263..300.932 rows=5704 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=6167
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.736..0.738 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.407..15.409 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.741..0.742 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.041..5.043 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=1043.39..1716.87 rows=490 width=24) (actual time=224.102..294.433 rows=5704 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=6159
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..666.28 rows=2941 width=40) (actual time=27.423..78.231 rows=5704 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=5726
                ->  Hash  (cost=1035.10..1035.10 rows=497 width=16) (actual time=196.641..196.643 rows=2852 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 166kB
                      Buffers: shared hit=433
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..1035.10 rows=497 width=16) (actual time=12.378..192.196 rows=2852 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=433
  CTE base
    ->  Result  (cost=989.29..1270.53 rows=248 width=184) (actual time=1525.554..1726.479 rows=2852 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=138829
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.027..1.028 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.056..15.058 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.555..0.556 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.950..4.951 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Left Join  (cost=988.25..1268.87 rows=248 width=154) (actual time=1522.737..1719.870 rows=2852 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=138821
                ->  Hash Join  (cost=16.97..295.63 rows=745 width=128) (actual time=39.266..64.962 rows=2852 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=491
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..274.95 rows=1490 width=128) (actual time=15.882..25.660 rows=2852 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=374
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=23.362..23.364 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=117
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=5.457..23.253 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=117
                ->  Hash  (cost=968.28..968.28 rows=200 width=58) (actual time=1482.756..1482.796 rows=2852 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 211kB
                      Buffers: shared hit=138330
                      ->  Subquery Scan on p_1  (cost=962.78..968.28 rows=200 width=58) (actual time=1464.425..1476.632 rows=2852 loops=1)
                            Buffers: shared hit=138330
                            ->  HashAggregate  (cost=962.78..966.28 rows=200 width=58) (actual time=1464.421..1475.183 rows=2852 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 2177kB
                                  Buffers: shared hit=138330
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..9.80 rows=490 width=16) (actual time=0.003..1.757 rows=5704 loops=1)
                                  ->  Hash Join  (cost=735.67..836.60 rows=2450 width=152) (actual time=1399.978..1424.980 rows=5704 loops=1)
                                        Hash Cond: (f.order_line_id = p_2.id)
                                        Buffers: shared hit=138330
                                        ->  Hash Left Join  (cost=719.74..732.43 rows=1000 width=160) (actual time=1076.508..1082.388 rows=5704 loops=1)
... (141 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **18.06 ms** | Execution Time: **763.54 ms**

```text
Nested Loop  (cost=1868.88..1868.93 rows=1 width=101) (actual time=762.559..762.617 rows=1 loops=1)
  Buffers: shared hit=8335
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=14.502..14.504 rows=1 loops=1)
          Buffers: shared hit=17
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.794..0.799 rows=1 loops=1)
          Buffers: shared hit=2
  CTE products
    ->  Result  (cost=0.80..1577.17 rows=7222 width=74) (actual time=1.480..89.000 rows=1300 loops=1)
          One-Time Filter: ($2 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.411..0.412 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.80..1577.17 rows=7222 width=74) (actual time=0.508..76.815 rows=1300 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Filter: ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0))
                Rows Removed by Filter: 11700
                Buffers: shared hit=454
  CTE lots
    ->  Result  (cost=0.51..0.51 rows=1 width=52) (actual time=0.971..0.973 rows=0 loops=1)
          One-Time Filter: ($4 = app.current_company_id())
          Buffers: shared hit=4
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.414..0.415 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on batches b  (cost=0.51..0.51 rows=1 width=52) (actual time=0.018..0.019 rows=0 loops=1)
                Filter: (company_id = app.current_company_id())
  CTE places
    ->  Result  (cost=0.77..2.87 rows=1 width=35) (actual time=7.894..8.322 rows=4 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=31
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.451..0.452 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=6.492..6.493 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Seq Scan on locations loc  (cost=0.77..2.87 rows=1 width=35) (actual time=6.973..7.392 rows=4 loops=1)
                Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                Buffers: shared hit=27
  CTE units
    ->  Result  (cost=0.51..2.56 rows=4 width=20) (actual time=1.287..1.613 rows=4 loops=1)
          One-Time Filter: ($9 = app.current_company_id())
          Buffers: shared hit=13
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.514..0.515 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on units u  (cost=0.51..2.56 rows=4 width=20) (actual time=0.385..0.707 rows=4 loops=1)
                Filter: (company_id = app.current_company_id())
                Buffers: shared hit=9
  CTE base
    ->  Result  (cost=1.44..284.96 rows=1 width=249) (actual time=24.536..704.056 rows=2575 loops=1)
          One-Time Filter: ($11 = app.current_company_id())
          Buffers: shared hit=8316
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.630..0.631 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=10.837..10.838 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Nested Loop Left Join  (cost=0.92..284.44 rows=1 width=221) (actual time=23.387..698.732 rows=2575 loops=1)
                Join Filter: (b_1.id = l.batch_id)
                Buffers: shared hit=8310
                ->  Nested Loop  (cost=0.67..284.15 rows=1 width=185) (actual time=22.407..694.587 rows=2575 loops=1)
                      Join Filter: (l.location_id = loc_1.id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=8306
                      ->  Nested Loop  (cost=0.67..284.12 rows=1 width=149) (actual time=14.502..677.572 rows=2575 loops=1)
                            Buffers: shared hit=8275
                            ->  Nested Loop  (cost=0.67..284.09 rows=1 width=149) (actual time=14.496..652.817 rows=2575 loops=1)
                                  Buffers: shared hit=8275
                                  ->  Hash Join  (cost=0.13..173.09 rows=144 width=112) (actual time=3.200..112.778 rows=1300 loops=1)
                                        Hash Cond: (i_1.base_unit_id = u_1.id)
                                        Buffers: shared hit=471
                                        ->  CTE Scan on products i_1  (cost=0.00..144.44 rows=7222 width=96) (actual time=1.486..96.953 rows=1300 loops=1)
                                              Buffers: shared hit=458
                                        ->  Hash  (cost=0.08..0.08 rows=4 width=48) (actual time=1.698..1.702 rows=4 loops=1)
                                              Buckets: 1024  Batches: 1  Memory Usage: 9kB
... (51 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **19.66 ms** | Execution Time: **1234.89 ms**

```text
CTE Scan on g  (cost=11667.11..11667.13 rows=1 width=101) (actual time=1223.377..1223.457 rows=1 loops=1)
  Buffers: shared hit=40897
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=6.656..6.658 rows=1 loops=1)
          Buffers: shared hit=17
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=322.762..322.861 rows=250 loops=1)
          Buffers: shared hit=20116
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE quantities
    ->  GroupAggregate  (cost=1.06..1622.07 rows=20 width=80) (actual time=14.860..117.804 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19602
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.167..1.169 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=6.770..6.771 rows=1 loops=1)
                  Buffers: shared hit=18
          ->  Result  (cost=0.54..1618.17 rows=20 width=37) (actual time=9.341..59.146 rows=19455 loops=1)
                One-Time Filter: ($6 = app.current_company_id())
                Buffers: shared hit=19571
                ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1618.17 rows=20 width=37) (actual time=7.329..48.999 rows=19455 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: (location_id <> ALL ($7))
                      Buffers: shared hit=19567
          SubPlan 6
            ->  Result  (cost=0.77..2.88 rows=1 width=16) (actual time=5.164..5.445 rows=3 loops=1)
                  One-Time Filter: ($3 = app.current_company_id())
                  Buffers: shared hit=31
                  InitPlan 4 (returns $3)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.474..0.475 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $4)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=3.897..3.898 rows=1 loops=1)
                          Buffers: shared hit=18
                  ->  Seq Scan on locations loc  (cost=0.77..2.88 rows=1 width=16) (actual time=4.283..4.557 rows=3 loops=1)
                        Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                        Rows Removed by Filter: 1
                        Buffers: shared hit=27
  CTE kept
    ->  Result  (cost=2027.39..2430.88 rows=13000 width=166) (actual time=584.647..665.508 rows=13000 loops=1)
          One-Time Filter: (($16 = app.current_company_id()) AND ($12 = app.current_company_id()))
          Buffers: shared hit=40455
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=10.241..10.243 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 11 (returns $10)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.494..4.496 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=10.104..10.106 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.408..0.409 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 14 (returns $13)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.845..0.845 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 15 (returns $14)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.422..3.424 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 16 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.589..3.591 rows=1 loops=1)
                  Buffers: shared hit=15
          InitPlan 17 (returns $16)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.501..0.503 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=2025.31..2201.30 rows=13000 width=206) (actual time=558.005..612.769 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=40375
                ->  Hash Left Join  (cost=2022.70..2128.41 rows=13000 width=218) (actual time=556.844..600.656 rows=13000 loops=1)
                      Hash Cond: (i.id = ic.item_id)
                      Buffers: shared hit=40366
                      ->  Hash Left Join  (cost=1545.06..1616.64 rows=13000 width=205) (actual time=528.560..555.795 rows=13000 loops=1)
                            Hash Cond: (i.id = q.item_id)
                            Buffers: shared hit=40172
                            ->  Hash Right Join  (cost=1544.41..1567.04 rows=13000 width=141) (actual time=387.448..399.056 rows=13000 loops=1)
                                  Hash Cond: (low.item_id = i.id)
... (111 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **23.69 ms** | Execution Time: **1190.25 ms**

```text
Result  (cost=5184.06..5184.32 rows=1 width=69) (actual time=1187.931..1188.060 rows=1 loops=1)
  Buffers: shared hit=18322
  CTE customers
    ->  Result  (cost=0.77..16.90 rows=25 width=32) (actual time=15.478..43.815 rows=50 loops=1)
          One-Time Filter: ($0 = app.current_company_id())
          Buffers: shared hit=121
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.409..0.411 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.102..4.104 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Seq Scan on customers  (cost=0.77..16.90 rows=25 width=32) (actual time=4.888..33.172 rows=50 loops=1)
                Filter: ($1 AND (company_id = app.current_company_id()))
                Buffers: shared hit=117
  CTE orders
    ->  Result  (cost=2.12..494.17 rows=248 width=112) (actual time=61.941..382.071 rows=2846 loops=1)
          One-Time Filter: ($3 = app.current_company_id())
          Buffers: shared hit=499
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.730..0.731 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.609..15.611 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=1.59..493.65 rows=248 width=112) (actual time=60.774..379.184 rows=2846 loops=1)
                Hash Cond: (o.customer_id = c.id)
                Join Filter: app._order_list_match((o.status)::text, o.created_by, o.year, o.number, c.name, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true)
                Buffers: shared hit=495
                ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..289.85 rows=1487 width=104) (actual time=16.420..35.675 rows=2846 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($4 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-30'::date))
                      Rows Removed by Filter: 6
                      Buffers: shared hit=374
                ->  Hash  (cost=0.50..0.50 rows=25 width=48) (actual time=43.985..43.988 rows=50 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 12kB
                      Buffers: shared hit=121
                      ->  CTE Scan on customers c  (cost=0.00..0.50 rows=25 width=48) (actual time=15.485..43.912 rows=50 loops=1)
                            Buffers: shared hit=121
  CTE policies
    ->  Result  (cost=0.80..1382.17 rows=13000 width=22) (actual time=3.215..45.696 rows=13000 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.434..1.436 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items  (cost=0.80..1382.17 rows=13000 width=22) (actual time=1.030..34.416 rows=13000 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Buffers: shared hit=454
  CTE picked
    ->  Result  (cost=715.60..1032.96 rows=689 width=92) (actual time=450.289..587.815 rows=5692 loops=1)
          One-Time Filter: ($8 = app.current_company_id())
          Buffers: shared hit=6543
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.765..0.766 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.873..15.875 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Right Join  (cost=715.08..1030.72 rows=689 width=102) (actual time=449.017..583.765 rows=5692 loops=1)
                Hash Cond: (it.id = l.item_id)
                Buffers: shared hit=6539
                ->  CTE Scan on policies it  (cost=0.00..260.00 rows=13000 width=48) (actual time=3.221..96.269 rows=13000 loops=1)
                      Buffers: shared hit=458
                ->  Hash  (cost=711.72..711.72 rows=248 width=70) (actual time=445.392..445.398 rows=5692 loops=1)
                      Buckets: 8192 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 643kB
                      Buffers: shared hit=6081
                      ->  Hash Join  (cost=703.04..711.72 rows=248 width=70) (actual time=81.421..439.825 rows=5692 loops=1)
                            Hash Cond: (o_1.id = l.sales_order_id)
                            Buffers: shared hit=6081
                            ->  CTE Scan on orders o_1  (cost=0.00..4.96 rows=248 width=20) (actual time=0.002..348.022 rows=2846 loops=1)
                                  Buffers: shared hit=355
                            ->  Hash  (cost=666.28..666.28 rows=2941 width=66) (actual time=81.387..81.390 rows=5704 loops=1)
                                  Buckets: 8192 (originally 4096)  Batches: 1 (originally 1)  Memory Usage: 610kB
                                  Buffers: shared hit=5726
                                  ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..666.28 rows=2941 width=66) (actual time=16.755..49.828 rows=5704 loops=1)
                                        Index Cond: (company_id = app.current_company_id())
                                        Filter: $9
                                        Buffers: shared hit=5726
  CTE documents
... (223 more plan lines omitted)
```

# Mosaid Release Bar — Load Test Report

- Tested checkout `3968b190557380a3341ab613c014d65284ec2297` on 2026-11-30T08:11:56.187Z.
- The product API, contract and migrations match main `187bec7f9c322a2e0ecf785c617ec4d64ceda591`, which includes #170. Other local verification jobs shared the workstation.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **602.0 s** (target 600 s)
- **Total HTTP operations:** **9,680** (16.08 ops/s)
- **Total errors:** **0**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 159 | 0 | 2771.2 | ≤ 3,000 ms, zero errors | PASS |
| `flow:invoice_create_and_post` | 716 | 0 | 2473.9 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 506 | 0 | 2677.6 | ≤ 3,000 ms, zero errors | PASS |
| `orders.aggregate` | 506 | 0 | 2627.3 | ≤ 3,000 ms, zero errors | PASS |
| `stock.items` | 318 | 0 | 2824.0 | zero errors | PASS |
| `items.list` | 50 | 0 | 3647.6 | zero errors | PASS |
| `stock.on_hand` | 50 | 0 | 3041.3 | zero errors | PASS |
| All HTTP operations | 9680 | 0 | — | zero errors | PASS |
| Composite flow errors | — | 0 | — | zero errors | PASS |

On the [pre-fix main baseline](https://github.com/mrdata007/mosaid/blob/beb7df172585db1ec25f55684beb4f4557abcb19/docs/launch/load-test-report.md), the same gate recorded 113 errors in 5,019 HTTP operations. In the current run, the separate 200 ms bootstrap-read target in #129 remains open. Permissions measured 1,040.3 ms and company measured 1,220.3 ms p95.

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,443 |
| Stock movements (`stock_movements`) | 23,575 | 24,005 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 2,716 |
| Sales orders (`sales_orders`) | 2,000 | 2,716 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 2,716 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 648 |
| Payments (`payments`) | 1,750 | 2,070 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:quote_to_posted_invoice` | 716 | 0 | 3146.1 | 6354.0 | 12977.6 |
| `flow:sign_in` | 159 | 0 | 1435.9 | 2771.2 | 5248.2 |
| `flow:accueil_dashboard` | 506 | 0 | 1409.1 | 2677.6 | 11868.5 |
| `flow:invoice_create_and_post` | 716 | 0 | 1025.9 | 2473.9 | 5760.5 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 506 | 0 | 646.8 | 1334.6 | 2514.3 |
| `auth.login` | 159 | 0 | 892.5 | 1923.9 | 4442.6 |
| `checks.waiting` | 506 | 0 | 623.6 | 1416.6 | 2579.8 |
| `customers.list` | 125 | 0 | 494.6 | 1342.6 | 3005.4 |
| `invoices.aggregate` | 506 | 0 | 565.4 | 1276.9 | 1992.7 |
| `invoices.create` | 716 | 0 | 479.8 | 1353.8 | 5239.8 |
| `invoices.list` | 172 | 0 | 590.2 | 1241.7 | 1617.0 |
| `invoices.post` | 716 | 0 | 477.8 | 1322.5 | 4150.1 |
| `items.get` | 119 | 0 | 1161.3 | 2051.5 | 2358.6 |
| `items.list` | 50 | 0 | 2065.1 | 3647.6 | 4545.2 |
| `me.company` | 159 | 0 | 473.1 | 1220.3 | 1662.2 |
| `me.permissions` | 159 | 0 | 350.6 | 1040.3 | 1610.2 |
| `orders.aggregate` | 506 | 0 | 1378.9 | 2627.3 | 11867.4 |
| `orders.get` | 716 | 0 | 629.8 | 1424.6 | 5540.1 |
| `orders.list` | 178 | 0 | 1955.9 | 3145.7 | 3665.7 |
| `payments.list` | 35 | 0 | 589.1 | 1211.3 | 1295.5 |
| `payments.record` | 320 | 0 | 505.0 | 1317.2 | 3296.8 |
| `purchase_orders.kpis` | 506 | 0 | 655.2 | 1427.0 | 2415.5 |
| `quotes.accept` | 716 | 0 | 348.5 | 1178.4 | 5307.5 |
| `quotes.create` | 716 | 0 | 508.5 | 1282.1 | 3734.6 |
| `quotes.list` | 100 | 0 | 630.0 | 1277.8 | 2203.4 |
| `quotes.send` | 716 | 0 | 363.2 | 1178.8 | 2643.5 |
| `receipts.draft` | 48 | 0 | 353.4 | 1441.7 | 2254.8 |
| `receipts.post` | 48 | 0 | 541.7 | 1375.4 | 2703.2 |
| `receipts.update` | 48 | 0 | 453.3 | 1202.6 | 1570.3 |
| `stock.items` | 318 | 0 | 1757.9 | 2824.0 | 8346.2 |
| `stock.on_hand` | 50 | 0 | 1417.4 | 3041.3 | 3740.3 |
| `stock.post` | 138 | 0 | 359.7 | 1304.9 | 3467.7 |
| `stock.reorder` | 506 | 0 | 1108.9 | 1990.0 | 3877.1 |
| `stock.transfer` | 122 | 0 | 396.3 | 1180.7 | 1778.8 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 50 | 0 | 2065.1 | 3647.6 | 4545.2 |
| 2 | `orders.list` | 178 | 0 | 1955.9 | 3145.7 | 3665.7 |
| 3 | `stock.on_hand` | 50 | 0 | 1417.4 | 3041.3 | 3740.3 |
| 4 | `stock.items` | 318 | 0 | 1757.9 | 2824.0 | 8346.2 |
| 5 | `orders.aggregate` | 506 | 0 | 1378.9 | 2627.3 | 11867.4 |
| 6 | `items.get` | 119 | 0 | 1161.3 | 2051.5 | 2358.6 |
| 7 | `stock.reorder` | 506 | 0 | 1108.9 | 1990.0 | 3877.1 |
| 8 | `auth.login` | 159 | 0 | 892.5 | 1923.9 | 4442.6 |
| 9 | `receipts.draft` | 48 | 0 | 353.4 | 1441.7 | 2254.8 |
| 10 | `purchase_orders.kpis` | 506 | 0 | 655.2 | 1427.0 | 2415.5 |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **23.32 ms** | Execution Time: **4893.26 ms**

```text
Sort  (cost=9187.31..9219.81 rows=13000 width=241) (actual time=4887.248..4889.513 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=33967
  CTE usable
    ->  GroupAggregate  (cost=2.34..1601.25 rows=5 width=48) (actual time=55.308..203.665 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19941
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=18.138..18.140 rows=1 loops=1)
                  Buffers: shared hit=288
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.345..0.346 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=28.833..28.834 rows=1 loops=1)
                  Buffers: shared hit=118
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.397..0.398 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=5.504..5.506 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Result  (cost=1.04..1599.87 rows=5 width=21) (actual time=55.223..150.929 rows=19443 loops=1)
                One-Time Filter: ($0 AND ($3 = app.current_company_id()) AND ($1 = app.current_company_id()))
                Buffers: shared hit=19941
                ->  Nested Loop  (cost=1.04..1599.87 rows=5 width=21) (actual time=35.494..123.178 rows=19443 loops=1)
                      Join Filter: (l.location_id = loc.id)
                      Rows Removed by Join Filter: 6443
                      Buffers: shared hit=19645
                      ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1596.95 rows=20 width=37) (actual time=29.288..86.494 rows=19443 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: (location_id <> ALL ($2))
                            Buffers: shared hit=19624
                      ->  Materialize  (cost=0.00..2.12 rows=1 width=16) (actual time=0.000..0.001 rows=1 loops=19443)
                            Buffers: shared hit=21
                            ->  Seq Scan on locations loc  (cost=0.00..2.11 rows=1 width=16) (actual time=6.072..6.190 rows=2 loops=1)
                                  Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                                  Buffers: shared hit=21
  CTE mode
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=17.878..17.879 rows=1 loops=1)
          Buffers: shared hit=213
  InitPlan 8 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=179.687..179.689 rows=1 loops=1)
          Buffers: shared hit=13
  InitPlan 9 (returns $8)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.291..14.293 rows=1 loops=1)
          Buffers: shared hit=12
  InitPlan 10 (returns $9)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=55.238..55.240 rows=1 loops=1)
          Buffers: shared hit=12
  InitPlan 11 (returns $10)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.006..1.007 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 12 (returns $11)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.902..0.903 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 13 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.362..15.364 rows=1 loops=1)
          Buffers: shared hit=133
  InitPlan 14 (returns $13)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=63.465..63.466 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 15 (returns $14)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=225.019..225.020 rows=1 loops=1)
          Buffers: shared hit=12
  InitPlan 16 (returns $15)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.454..1.455 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $16)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1489.79..6694.89 rows=13000 width=241) (actual time=3608.375..3796.459 rows=13000 loops=1)
        One-Time Filter: ($10 = app.current_company_id())
        Buffers: shared hit=33964
        ->  Hash Left Join  (cost=1489.79..3152.39 rows=13000 width=188) (actual time=3357.188..3504.037 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=33923
              ->  Hash Left Join  (cost=1489.02..3117.48 rows=13000 width=200) (actual time=3297.253..3420.556 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=33917
... (50 more plan lines omitted)
```

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **36.13 ms** | Execution Time: **3868.33 ms**

```text
Result  (cost=3117.40..3117.66 rows=1 width=101) (actual time=3862.083..3862.175 rows=1 loops=1)
  Buffers: shared hit=133668
  CTE picked
    ->  Result  (cost=1031.52..1674.76 rows=469 width=24) (actual time=136.681..180.381 rows=5432 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=5846
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.467..0.469 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.544..3.546 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.864..0.866 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=11.980..11.981 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Join  (cost=1031.52..1674.76 rows=469 width=24) (actual time=134.072..175.896 rows=5432 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=5838
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..636.38 rows=2814 width=40) (actual time=4.309..40.507 rows=5432 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=5451
                ->  Hash  (cost=1023.22..1023.22 rows=498 width=16) (actual time=129.743..129.747 rows=2716 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 160kB
                      Buffers: shared hit=387
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..1023.22 rows=498 width=16) (actual time=13.591..123.873 rows=2716 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=387
  CTE base
    ->  Result  (cost=960.16..1228.25 rows=249 width=184) (actual time=3544.096..3761.984 rows=2716 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=132724
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.486..0.487 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=11.195..11.197 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.884..0.885 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.039..4.040 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Left Join  (cost=959.12..1226.58 rows=249 width=154) (actual time=3541.480..3756.671 rows=2716 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=132716
                ->  Hash Join  (cost=16.97..282.48 rows=746 width=128) (actual time=31.409..77.310 rows=2716 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=443
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..261.78 rows=1493 width=128) (actual time=11.789..27.039 rows=2716 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=328
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=19.601..19.603 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=115
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=4.618..19.519 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=115
                ->  Hash  (cost=939.15..939.15 rows=200 width=58) (actual time=3501.704..3501.743 rows=2716 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 202kB
                      Buffers: shared hit=132273
                      ->  Subquery Scan on p_1  (cost=933.65..939.15 rows=200 width=58) (actual time=3484.672..3499.597 rows=2716 loops=1)
                            Buffers: shared hit=132273
                            ->  HashAggregate  (cost=933.65..937.15 rows=200 width=58) (actual time=3484.669..3498.615 rows=2716 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 2177kB
                                  Buffers: shared hit=132273
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..9.38 rows=469 width=16) (actual time=0.005..8.448 rows=5432 loops=1)
                                  ->  Hash Join  (cost=715.50..812.88 rows=2345 width=152) (actual time=3403.098..3414.547 rows=5432 loops=1)
                                        Hash Cond: (f.order_line_id = p_2.id)
                                        Buffers: shared hit=132273
                                        ->  Hash Left Join  (cost=700.25..712.94 rows=1000 width=160) (actual time=3210.078..3215.141 rows=5432 loops=1)
... (141 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **32.84 ms** | Execution Time: **1130.88 ms**

```text
Nested Loop  (cost=1868.48..1868.53 rows=1 width=101) (actual time=1129.903..1129.961 rows=1 loops=1)
  Buffers: shared hit=8328
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=17.035..17.036 rows=1 loops=1)
          Buffers: shared hit=15
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.913..0.917 rows=1 loops=1)
          Buffers: shared hit=2
  CTE products
    ->  Result  (cost=0.80..1577.17 rows=7222 width=74) (actual time=12.938..174.850 rows=1300 loops=1)
          One-Time Filter: ($2 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.736..0.737 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.80..1577.17 rows=7222 width=74) (actual time=11.576..172.460 rows=1300 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Filter: ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0))
                Rows Removed by Filter: 11700
                Buffers: shared hit=454
  CTE lots
    ->  Result  (cost=0.51..0.51 rows=1 width=52) (actual time=1.880..1.882 rows=0 loops=1)
          One-Time Filter: ($4 = app.current_company_id())
          Buffers: shared hit=4
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.327..1.328 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on batches b  (cost=0.51..0.51 rows=1 width=52) (actual time=0.015..0.015 rows=0 loops=1)
                Filter: (company_id = app.current_company_id())
  CTE places
    ->  Result  (cost=0.77..2.87 rows=1 width=35) (actual time=29.739..30.135 rows=4 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=29
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.573..0.575 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=27.883..27.885 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Seq Scan on locations loc  (cost=0.77..2.87 rows=1 width=35) (actual time=28.632..29.020 rows=4 loops=1)
                Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                Buffers: shared hit=25
  CTE units
    ->  Result  (cost=0.51..2.56 rows=4 width=20) (actual time=1.925..2.273 rows=4 loops=1)
          One-Time Filter: ($9 = app.current_company_id())
          Buffers: shared hit=13
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.730..0.732 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on units u  (cost=0.51..2.56 rows=4 width=20) (actual time=0.721..1.064 rows=4 loops=1)
                Filter: (company_id = app.current_company_id())
                Buffers: shared hit=9
  CTE base
    ->  Result  (cost=1.44..284.56 rows=1 width=249) (actual time=64.303..1022.778 rows=2575 loops=1)
          One-Time Filter: ($11 = app.current_company_id())
          Buffers: shared hit=8311
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.472..0.473 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=15.767..15.768 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Nested Loop Left Join  (cost=0.92..284.04 rows=1 width=221) (actual time=63.184..1018.441 rows=2575 loops=1)
                Join Filter: (b_1.id = l.batch_id)
                Buffers: shared hit=8305
                ->  Nested Loop  (cost=0.67..283.75 rows=1 width=185) (actual time=61.293..1003.447 rows=2575 loops=1)
                      Join Filter: (l.location_id = loc_1.id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=8301
                      ->  Nested Loop  (cost=0.67..283.72 rows=1 width=149) (actual time=31.542..964.933 rows=2575 loops=1)
                            Buffers: shared hit=8272
                            ->  Nested Loop  (cost=0.67..283.69 rows=1 width=149) (actual time=31.536..952.301 rows=2575 loops=1)
                                  Buffers: shared hit=8272
                                  ->  Hash Join  (cost=0.13..173.09 rows=144 width=112) (actual time=15.258..194.440 rows=1300 loops=1)
                                        Hash Cond: (i_1.base_unit_id = u_1.id)
                                        Buffers: shared hit=471
                                        ->  CTE Scan on products i_1  (cost=0.00..144.44 rows=7222 width=96) (actual time=12.945..176.981 rows=1300 loops=1)
                                              Buffers: shared hit=458
                                        ->  Hash  (cost=0.08..0.08 rows=4 width=48) (actual time=2.293..2.295 rows=4 loops=1)
                                              Buckets: 1024  Batches: 1  Memory Usage: 9kB
... (51 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **71.39 ms** | Execution Time: **1572.05 ms**

```text
CTE Scan on g  (cost=11645.89..11645.91 rows=1 width=101) (actual time=1570.060..1570.137 rows=1 loops=1)
  Buffers: shared hit=40781
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=17.045..17.048 rows=1 loops=1)
          Buffers: shared hit=15
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=452.673..452.774 rows=250 loops=1)
          Buffers: shared hit=20069
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE quantities
    ->  GroupAggregate  (cost=1.06..1600.85 rows=20 width=80) (actual time=45.408..277.563 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19555
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.889..0.891 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=15.050..15.051 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Result  (cost=0.54..1596.95 rows=20 width=37) (actual time=17.130..129.455 rows=19443 loops=1)
                One-Time Filter: ($6 = app.current_company_id())
                Buffers: shared hit=19526
                ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1596.95 rows=20 width=37) (actual time=15.554..107.222 rows=19443 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: (location_id <> ALL ($7))
                      Buffers: shared hit=19522
          SubPlan 6
            ->  Result  (cost=0.77..2.88 rows=1 width=16) (actual time=27.536..28.174 rows=3 loops=1)
                  One-Time Filter: ($3 = app.current_company_id())
                  Buffers: shared hit=29
                  InitPlan 4 (returns $3)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=11.656..11.657 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $4)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=5.012..5.014 rows=1 loops=1)
                          Buffers: shared hit=16
                  ->  Seq Scan on locations loc  (cost=0.77..2.88 rows=1 width=16) (actual time=15.257..15.887 rows=3 loops=1)
                        Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                        Rows Removed by Filter: 1
                        Buffers: shared hit=25
  CTE kept
    ->  Result  (cost=2027.39..2430.88 rows=13000 width=166) (actual time=1003.747..1102.513 rows=13000 loops=1)
          One-Time Filter: (($16 = app.current_company_id()) AND ($12 = app.current_company_id()))
          Buffers: shared hit=40347
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=20.076..20.078 rows=1 loops=1)
                  Buffers: shared hit=25
          InitPlan 11 (returns $10)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.637..3.638 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=7.928..7.930 rows=1 loops=1)
                  Buffers: shared hit=25
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.628..0.630 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 14 (returns $13)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.892..0.893 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 15 (returns $14)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.549..3.551 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 16 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.238..3.239 rows=1 loops=1)
                  Buffers: shared hit=13
          InitPlan 17 (returns $16)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.471..0.472 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=2025.31..2201.30 rows=13000 width=206) (actual time=969.831..1037.363 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=40277
                ->  Hash Left Join  (cost=2022.70..2128.41 rows=13000 width=218) (actual time=957.915..1009.762 rows=13000 loops=1)
                      Hash Cond: (i.id = ic.item_id)
                      Buffers: shared hit=40268
                      ->  Hash Left Join  (cost=1545.06..1616.64 rows=13000 width=205) (actual time=873.945..907.988 rows=13000 loops=1)
                            Hash Cond: (i.id = q.item_id)
                            Buffers: shared hit=40078
                            ->  Hash Right Join  (cost=1544.41..1567.04 rows=13000 width=141) (actual time=532.104..546.850 rows=13000 loops=1)
                                  Hash Cond: (low.item_id = i.id)
... (111 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **29.12 ms** | Execution Time: **794.64 ms**

```text
Result  (cost=5068.97..5069.23 rows=1 width=69) (actual time=792.267..792.391 rows=1 loops=1)
  Buffers: shared hit=17605
  CTE customers
    ->  Result  (cost=0.77..16.90 rows=25 width=32) (actual time=4.536..18.091 rows=50 loops=1)
          One-Time Filter: ($0 = app.current_company_id())
          Buffers: shared hit=119
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.361..0.363 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.384..3.386 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Seq Scan on customers  (cost=0.77..16.90 rows=25 width=32) (actual time=3.804..17.319 rows=50 loops=1)
                Filter: ($1 AND (company_id = app.current_company_id()))
                Buffers: shared hit=115
  CTE orders
    ->  Result  (cost=2.12..481.04 rows=248 width=112) (actual time=23.252..196.006 rows=2710 loops=1)
          One-Time Filter: ($3 = app.current_company_id())
          Buffers: shared hit=451
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.554..0.556 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.099..3.101 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Join  (cost=1.59..480.52 rows=248 width=112) (actual time=22.289..192.947 rows=2710 loops=1)
                Hash Cond: (o.customer_id = c.id)
                Join Filter: app._order_list_match((o.status)::text, o.created_by, o.year, o.number, c.name, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true)
                Buffers: shared hit=447
                ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..276.71 rows=1489 width=104) (actual time=3.761..8.420 rows=2710 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($4 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-30'::date))
                      Rows Removed by Filter: 6
                      Buffers: shared hit=328
                ->  Hash  (cost=0.50..0.50 rows=25 width=48) (actual time=18.224..18.227 rows=50 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 12kB
                      Buffers: shared hit=119
                      ->  CTE Scan on customers c  (cost=0.00..0.50 rows=25 width=48) (actual time=4.542..18.166 rows=50 loops=1)
                            Buffers: shared hit=119
  CTE policies
    ->  Result  (cost=0.80..1382.17 rows=13000 width=22) (actual time=2.737..38.170 rows=13000 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.238..1.239 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items  (cost=0.80..1382.17 rows=13000 width=22) (actual time=0.671..23.054 rows=13000 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Buffers: shared hit=454
  CTE picked
    ->  Result  (cost=684.11..1001.76 rows=712 width=92) (actual time=241.370..314.175 rows=5420 loops=1)
          One-Time Filter: ($8 = app.current_company_id())
          Buffers: shared hit=6224
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.474..0.475 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=2.900..2.902 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Right Join  (cost=683.59..999.46 rows=712 width=102) (actual time=240.463..309.499 rows=5420 loops=1)
                Hash Cond: (it.id = l.item_id)
                Buffers: shared hit=6220
                ->  CTE Scan on policies it  (cost=0.00..260.00 rows=13000 width=48) (actual time=2.743..50.066 rows=13000 loops=1)
                      Buffers: shared hit=458
                ->  Hash  (cost=680.23..680.23 rows=248 width=70) (actual time=237.462..237.467 rows=5420 loops=1)
                      Buckets: 8192 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 615kB
                      Buffers: shared hit=5762
                      ->  Hash Join  (cost=671.55..680.23 rows=248 width=70) (actual time=35.793..231.888 rows=5420 loops=1)
                            Hash Cond: (o_1.id = l.sales_order_id)
                            Buffers: shared hit=5762
                            ->  CTE Scan on orders o_1  (cost=0.00..4.96 rows=248 width=20) (actual time=0.001..188.685 rows=2710 loops=1)
                                  Buffers: shared hit=311
                            ->  Hash  (cost=636.38..636.38 rows=2814 width=66) (actual time=35.772..35.775 rows=5432 loops=1)
                                  Buckets: 8192 (originally 4096)  Batches: 1 (originally 1)  Memory Usage: 584kB
                                  Buffers: shared hit=5451
                                  ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..636.38 rows=2814 width=66) (actual time=3.321..22.493 rows=5432 loops=1)
                                        Index Cond: (company_id = app.current_company_id())
                                        Filter: $9
                                        Buffers: shared hit=5451
  CTE documents
... (223 more plan lines omitted)
```


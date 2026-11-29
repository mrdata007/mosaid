# Mosaid Release Bar — Load Test Report

- Tested checkout `be0e0276d3a37d117f5236fd65e71db12bb18854` on 2026-11-29T22:12:33.936Z.
- The API, contract and database migrations match main `760f76e61cd2689de6ac646f65d677a2d2cc87c6`. Browser and unit checks shared the workstation during this run.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **614.5 s** (target 600 s)
- **Total HTTP operations:** **5,019** (8.17 ops/s)
- **Total errors:** **113**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 78 | 0 | 4383.6 | ≤ 3,000 ms, zero errors | FAIL |
| `flow:invoice_create_and_post` | 376 | 0 | 2083.4 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 260 | 0 | 10260.6 | ≤ 3,000 ms, zero errors | FAIL |
| `orders.aggregate` | 260 | 0 | 10257.1 | ≤ 3,000 ms, zero errors | FAIL |
| `stock.items` | 165 | 73 | 15927.5 | zero errors | FAIL |
| `items.list` | 32 | 32 | 16055.1 | zero errors | FAIL |
| `stock.on_hand` | 22 | 8 | 15460.7 | zero errors | FAIL |
| All HTTP operations | 5019 | 113 | — | zero errors | FAIL |
| Composite flow errors | — | 0 | — | zero errors | PASS |

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,410 |
| Stock movements (`stock_movements`) | 23,575 | 23,800 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 2,376 |
| Sales orders (`sales_orders`) | 2,000 | 2,376 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 2,376 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 625 |
| Payments (`payments`) | 1,750 | 1,910 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:accueil_dashboard` | 260 | 0 | 5530.0 | 10260.6 | 13951.3 |
| `flow:quote_to_posted_invoice` | 376 | 0 | 2769.0 | 5045.3 | 12640.6 |
| `flow:sign_in` | 78 | 0 | 2242.2 | 4383.6 | 4732.6 |
| `flow:invoice_create_and_post` | 376 | 0 | 816.6 | 2083.4 | 9338.9 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 260 | 0 | 587.4 | 1528.1 | 2819.5 |
| `auth.login` | 78 | 0 | 1519.5 | 3172.7 | 3948.6 |
| `checks.waiting` | 260 | 0 | 942.6 | 2335.2 | 3652.1 |
| `customers.list` | 62 | 0 | 517.9 | 1430.8 | 2839.0 |
| `invoices.aggregate` | 260 | 0 | 1631.8 | 3087.7 | 4167.4 |
| `invoices.create` | 376 | 0 | 364.7 | 1204.8 | 1917.3 |
| `invoices.list` | 92 | 0 | 555.0 | 1502.2 | 1685.9 |
| `invoices.post` | 376 | 0 | 385.8 | 1092.0 | 8226.6 |
| `items.get` | 63 | 0 | 902.7 | 1809.6 | 3349.6 |
| `items.list` | 32 | 32 | 15340.5 | 16055.1 | 16095.5 |
| `me.company` | 78 | 0 | 395.5 | 1465.1 | 1740.8 |
| `me.permissions` | 78 | 0 | 633.3 | 1681.0 | 2074.7 |
| `orders.aggregate` | 260 | 0 | 5529.1 | 10257.1 | 13950.0 |
| `orders.get` | 376 | 0 | 518.1 | 1446.6 | 1900.5 |
| `orders.list` | 90 | 0 | 1607.5 | 3227.2 | 5312.4 |
| `payments.list` | 17 | 0 | 544.3 | 1206.3 | 1206.3 |
| `payments.record` | 160 | 0 | 464.0 | 1513.8 | 8167.5 |
| `purchase_orders.kpis` | 260 | 0 | 795.5 | 2048.7 | 3569.4 |
| `quotes.accept` | 376 | 0 | 292.1 | 1004.3 | 2658.4 |
| `quotes.create` | 376 | 0 | 460.5 | 1463.1 | 2987.5 |
| `quotes.list` | 53 | 0 | 709.1 | 1375.5 | 1863.7 |
| `quotes.send` | 376 | 0 | 283.6 | 1216.7 | 2843.1 |
| `receipts.draft` | 25 | 0 | 325.6 | 914.5 | 1242.9 |
| `receipts.post` | 25 | 0 | 353.7 | 1117.8 | 1300.5 |
| `receipts.update` | 25 | 0 | 292.9 | 1016.2 | 2647.7 |
| `stock.items` | 165 | 73 | 7171.4 | 15927.5 | 16929.1 |
| `stock.on_hand` | 22 | 8 | 13768.6 | 15460.7 | 16368.1 |
| `stock.post` | 76 | 0 | 359.7 | 1143.1 | 2021.0 |
| `stock.reorder` | 260 | 0 | 1304.8 | 2835.4 | 4540.7 |
| `stock.transfer` | 62 | 0 | 341.2 | 1364.2 | 1892.5 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 32 | 32 | 15340.5 | 16055.1 | 16095.5 |
| 2 | `stock.items` | 165 | 73 | 7171.4 | 15927.5 | 16929.1 |
| 3 | `stock.on_hand` | 22 | 8 | 13768.6 | 15460.7 | 16368.1 |
| 4 | `orders.aggregate` | 260 | 0 | 5529.1 | 10257.1 | 13950.0 |
| 5 | `orders.list` | 90 | 0 | 1607.5 | 3227.2 | 5312.4 |
| 6 | `auth.login` | 78 | 0 | 1519.5 | 3172.7 | 3948.6 |
| 7 | `invoices.aggregate` | 260 | 0 | 1631.8 | 3087.7 | 4167.4 |
| 8 | `stock.reorder` | 260 | 0 | 1304.8 | 2835.4 | 4540.7 |
| 9 | `checks.waiting` | 260 | 0 | 942.6 | 2335.2 | 3652.1 |
| 10 | `purchase_orders.kpis` | 260 | 0 | 795.5 | 2048.7 | 3569.4 |

## Error Samples

- `t+20s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-2p"}`
- `t+20s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-2t"}`
- `t+33s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-5e"}`
- `t+33s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-5j"}`
- `t+38s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-68"}`
- `t+43s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-7p"}`
- `t+53s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ae"}`
- `t+57s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-b7"}`
- `t+61s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-bt"}`
- `t+65s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-cv"}`
- `t+66s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-df"}`
- `t+75s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ez"}`
- `t+78s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-fr"}`
- `t+81s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-gl"}`
- `t+87s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-i2"}`
- `t+91s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ir"}`
- `t+95s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-jn"}`
- `t+100s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-la"}`
- `t+101s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-lt"}`
- `t+102s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-m5"}`
- `t+113s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-nu"}`
- `t+120s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-pt"}`
- `t+122s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-q7"}`
- `t+124s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-qq"}`
- `t+128s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-rm"}`
- `t+131s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-s9"}`
- `t+139s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-uj"}`
- `t+142s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-v6"}`
- `t+155s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-xm"}`
- `t+163s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-102"}`
- `t+163s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-103"}`
- `t+173s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-12a"}`
- `t+182s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-14h"}`
- `t+212s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1dj"}`
- `t+217s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1fa"}`
- `t+221s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1gq"}`
- `t+222s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1h1"}`
- `t+233s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1jg"}`
- `t+233s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1jm"}`
- `t+238s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1km"}`
- `t+251s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1mn"}`
- `t+252s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1mz"}`
- `t+253s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1n0"}`
- `t+257s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1o5"}`
- `t+267s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1pv"}`
- `t+268s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1q4"}`
- `t+272s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1rg"}`
- `t+283s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1tg"}`
- `t+285s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1u4"}`
- `t+288s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1uj"}`

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **15.28 ms** | Execution Time: **12959.74 ms**

```text
Sort  (cost=372828.87..372861.37 rows=13000 width=241) (actual time=12890.150..12892.520 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=222054
  InitPlan 1 (returns $0)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=9.251..9.253 rows=1 loops=1)
          Buffers: shared hit=47
  InitPlan 7 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=6.883..6.885 rows=1 loops=1)
          Buffers: shared hit=12
  InitPlan 11 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.895..4.897 rows=1 loops=1)
          Buffers: shared hit=12
  InitPlan 15 (returns $17)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.078..1.079 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 16 (returns $18)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.576..0.577 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $19)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=14.827..14.828 rows=1 loops=1)
          Buffers: shared hit=371
  InitPlan 18 (returns $20)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.453..1.455 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 19 (returns $21)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=996.34..371938.49 rows=13000 width=241) (actual time=252.022..12669.718 rows=13000 loops=1)
        One-Time Filter: ($17 = app.current_company_id())
        Buffers: shared hit=222051
        ->  Hash Left Join  (cost=996.34..2445.99 rows=13000 width=158) (actual time=67.575..199.135 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=13836
              ->  Hash Left Join  (cost=995.57..2411.08 rows=13000 width=154) (actual time=64.687..166.248 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=13830
                    ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.54..1381.91 rows=13000 width=146) (actual time=0.662..28.472 rows=13000 loops=1)
                          Index Cond: (company_id = app.current_company_id())
                          Buffers: shared hit=454
                    ->  Hash  (cost=913.78..913.78 rows=6500 width=40) (actual time=63.871..64.027 rows=13000 loops=1)
                          Buckets: 16384 (originally 8192)  Batches: 1 (originally 1)  Memory Usage: 1043kB
                          Buffers: shared hit=13376
                          ->  Result  (cost=0.54..913.78 rows=6500 width=40) (actual time=17.124..46.846 rows=13000 loops=1)
                                One-Time Filter: (($18 = app.current_company_id()) AND ($17 = app.current_company_id()))
                                Buffers: shared hit=13376
                                ->  Index Scan using item_catalog_costs_pkey on item_catalog_costs c  (cost=0.54..913.78 rows=6500 width=40) (actual time=15.585..39.574 rows=13000 loops=1)
                                      Index Cond: (company_id = app.current_company_id())
                                      Filter: $19
                                      Buffers: shared hit=13370
              ->  Hash  (cost=0.51..0.51 rows=1 width=36) (actual time=2.790..2.793 rows=0 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=6
                    ->  Result  (cost=0.51..0.51 rows=1 width=36) (actual time=2.787..2.789 rows=0 loops=1)
                          One-Time Filter: (($20 = app.current_company_id()) AND ($17 = app.current_company_id()))
                          Buffers: shared hit=6
                          ->  Seq Scan on item_default_sale_vat v  (cost=0.51..0.51 rows=1 width=36) (actual time=0.011..0.012 rows=0 loops=1)
                                Filter: ($21 AND (company_id = app.current_company_id()))
        SubPlan 6
          ->  Aggregate  (cost=10.49..10.50 rows=1 width=32) (actual time=0.046..0.046 rows=1 loops=13000)
                Buffers: shared hit=64892
                InitPlan 2 (returns $3)
                  ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.800..0.801 rows=1 loops=1)
                        Buffers: shared hit=2
                InitPlan 3 (returns $4)
                  ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=17.996..17.997 rows=1 loops=1)
                        Buffers: shared hit=118
                InitPlan 4 (returns $5)
                  ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.711..0.712 rows=1 loops=1)
                        Buffers: shared hit=2
                InitPlan 5 (returns $6)
                  ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=6.568..6.569 rows=1 loops=1)
                        Buffers: shared hit=16
                ->  Result  (cost=0.29..9.45 rows=1 width=5) (actual time=0.031..0.038 rows=1 loops=13000)
                      One-Time Filter: (($5 = i.company_id) AND ($3 = i.company_id))
                      Buffers: shared hit=64892
                      ->  Nested Loop  (cost=0.29..9.45 rows=1 width=5) (actual time=0.028..0.035 rows=1 loops=13000)
                            Join Filter: (l.location_id = loc.id)
                            Rows Removed by Join Filter: 0
                            Buffers: shared hit=64888
                            ->  Index Scan using stock_levels_key on stock_levels l  (cost=0.29..8.32 rows=1 width=37) (actual time=0.017..0.020 rows=1 loops=13000)
... (42 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **8.78 ms** | Execution Time: **19029.44 ms**

```text
CTE Scan on g  (cost=793473.76..793473.78 rows=1 width=101) (actual time=18998.312..18998.444 rows=1 loops=1)
  Buffers: shared hit=351905
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=3887.103..3887.105 rows=1 loops=1)
          Buffers: shared hit=15
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=226.049..226.110 rows=250 loops=1)
          Buffers: shared hit=20032
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE kept
    ->  Result  (cost=4.96..787534.12 rows=13000 width=178) (actual time=312.480..14890.588 rows=13000 loops=1)
          One-Time Filter: (($43 = app.current_company_id()) AND ($42 = app.current_company_id()))
          Buffers: shared hit=351884
          InitPlan 14 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=7.244..7.246 rows=1 loops=1)
                  Buffers: shared hit=25
          InitPlan 19 (returns $21)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.502..4.503 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 20 (returns $22)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=7.117..7.119 rows=1 loops=1)
                  Buffers: shared hit=25
          InitPlan 25 (returns $28)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.900..3.902 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 29 (returns $33)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.533..5.535 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 36 (returns $42)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.528..0.529 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 37 (returns $43)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.368..0.411 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=3.14..1454.80 rows=13000 width=129) (actual time=0.956..108.432 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=463
                ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.54..1381.91 rows=13000 width=125) (actual time=0.373..37.460 rows=13000 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: active
                      Buffers: shared hit=454
                ->  Hash  (cost=2.05..2.05 rows=4 width=36) (actual time=0.558..0.561 rows=4 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 9kB
                      Buffers: shared hit=9
                      ->  Seq Scan on units u  (cost=0.00..2.05 rows=4 width=36) (actual time=0.329..0.546 rows=4 loops=1)
                            Filter: (company_id = app.current_company_id())
                            Buffers: shared hit=9
          SubPlan 6
            ->  Aggregate  (cost=8.84..8.85 rows=1 width=32) (actual time=0.034..0.034 rows=1 loops=13000)
                  Buffers: shared hit=45417
                  InitPlan 4 (returns $5)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.423..0.424 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $6)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=5.260..5.262 rows=1 loops=1)
                          Buffers: shared hit=16
                  ->  Result  (cost=0.29..8.32 rows=1 width=5) (actual time=0.020..0.025 rows=1 loops=13000)
                        One-Time Filter: ($5 = i.company_id)
                        Buffers: shared hit=45417
                        ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.29..8.32 rows=1 width=5) (actual time=0.017..0.021 rows=1 loops=13000)
                              Index Cond: ((company_id = i.company_id) AND (item_id = i.id))
                              Filter: (location_id <> ALL ($6))
                              Buffers: shared hit=45415
          SubPlan 11
            ->  Aggregate  (cost=10.49..10.50 rows=1 width=32) (actual time=0.040..0.040 rows=1 loops=13000)
                  Buffers: shared hit=64788
                  InitPlan 7 (returns $9)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.438..0.439 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 8 (returns $10)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.552..4.554 rows=1 loops=1)
                          Buffers: shared hit=16
                  InitPlan 9 (returns $11)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.537..0.538 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 10 (returns $12)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.511..4.512 rows=1 loops=1)
                          Buffers: shared hit=16
                  ->  Result  (cost=0.29..9.45 rows=1 width=5) (actual time=0.030..0.035 rows=1 loops=13000)
... (131 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **7.33 ms** | Execution Time: **4197.03 ms**

```text
Nested Loop  (cost=1691.35..1691.40 rows=1 width=101) (actual time=4196.008..4196.057 rows=1 loops=1)
  Buffers: shared hit=142358
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=3.920..3.922 rows=1 loops=1)
          Buffers: shared hit=15
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.546..0.551 rows=1 loops=1)
          Buffers: shared hit=2
  CTE base
    ->  Result  (cost=3.78..1690.41 rows=2 width=182) (actual time=15.806..4151.813 rows=2575 loops=1)
          One-Time Filter: (($6 = app.current_company_id()) AND ($5 = app.current_company_id()) AND ($4 = app.current_company_id()) AND ($2 = app.current_company_id()))
          Buffers: shared hit=142341
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.282..0.283 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=3.851..3.853 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.314..0.315 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.300..0.301 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.279..0.280 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=3.671..3.672 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.396..0.397 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Nested Loop Left Join  (cost=1.96..1688.58 rows=2 width=154) (actual time=13.335..4141.983 rows=2575 loops=1)
                Buffers: shared hit=142323
                ->  Nested Loop  (cost=0.82..1685.16 rows=2 width=134) (actual time=10.276..2662.237 rows=2575 loops=1)
                      Join Filter: (u.id = i.base_unit_id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=116571
                      ->  Seq Scan on units u  (cost=0.00..2.05 rows=4 width=36) (actual time=0.329..0.867 rows=4 loops=1)
                            Filter: (company_id = app.current_company_id())
                            Buffers: shared hit=9
                      ->  Materialize  (cost=0.82..1683.00 rows=2 width=162) (actual time=2.486..663.305 rows=2575 loops=4)
                            Buffers: shared hit=116562
                            ->  Nested Loop  (cost=0.82..1682.99 rows=2 width=162) (actual time=9.935..2641.951 rows=2575 loops=1)
                                  Buffers: shared hit=116562
                                  ->  Nested Loop  (cost=0.54..1665.85 rows=2 width=88) (actual time=8.230..167.761 rows=19410 loops=1)
                                        Join Filter: (l.location_id = loc.id)
                                        Rows Removed by Join Filter: 58230
                                        Buffers: shared hit=19512
                                        ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1663.56 rows=10 width=69) (actual time=4.173..97.872 rows=19410 loops=1)
                                              Index Cond: (company_id = app.current_company_id())
                                              Filter: ((location_id <> ALL ($3)) AND (qty_base > '0'::numeric))
                                              Buffers: shared hit=19487
                                        ->  Materialize  (cost=0.00..2.13 rows=1 width=51) (actual time=0.000..0.001 rows=4 loops=19410)
                                              Buffers: shared hit=25
                                              ->  Nested Loop  (cost=0.00..2.13 rows=1 width=51) (actual time=4.043..4.379 rows=4 loops=1)
                                                    Buffers: shared hit=25
                                                    ->  CTE Scan on lf lf_1  (cost=0.00..0.02 rows=1 width=0) (actual time=0.002..0.007 rows=1 loops=1)
                                                    ->  Seq Scan on locations loc  (cost=0.00..2.10 rows=1 width=51) (actual time=4.036..4.362 rows=4 loops=1)
                                                          Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                                                          Buffers: shared hit=25
                                  ->  Index Scan using items_pkey on items i  (cost=0.29..8.57 rows=1 width=90) (actual time=0.126..0.126 rows=0 loops=19410)
                                        Index Cond: (id = l.item_id)
                                        Filter: ((company_id = app.current_company_id()) AND ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0)))
                                        Rows Removed by Filter: 1
                                        Buffers: shared hit=97050
                ->  Result  (cost=0.12..1.20 rows=1 width=68) (actual time=0.571..0.571 rows=0 loops=2575)
                      One-Time Filter: (($8 = app.current_company_id()) AND ($6 = app.current_company_id()) AND ($5 = app.current_company_id()) AND ($4 = app.current_company_id()) AND ($2 = app.current_company_id()))
                      Buffers: shared hit=25752
                      ->  Index Scan using batches_pkey on batches b  (cost=0.12..1.20 rows=1 width=68) (actual time=0.001..0.001 rows=0 loops=2575)
                            Index Cond: (id = l.batch_id)
                            Filter: (company_id = app.current_company_id())
  InitPlan 11 (returns $12)
    ->  Aggregate  (cost=0.04..0.06 rows=1 width=4) (actual time=4167.549..4167.551 rows=1 loops=1)
          Buffers: shared hit=142341
          ->  CTE Scan on base  (cost=0.00..0.04 rows=2 width=0) (actual time=15.814..4162.658 rows=2575 loops=1)
                Buffers: shared hit=142341
  InitPlan 12 (returns $13)
    ->  Aggregate  (cost=0.04..0.06 rows=1 width=32) (actual time=1.035..1.037 rows=1 loops=1)
... (32 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **27.26 ms** | Execution Time: **1848.90 ms**

```text
Result  (cost=4289.33..4289.59 rows=1 width=69) (actual time=1847.074..1847.213 rows=1 loops=1)
  Buffers: shared hit=173842 dirtied=4
  CTE picked
    ->  Result  (cost=921.73..1479.97 rows=411 width=26) (actual time=62.439..75.109 rows=4730 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=5001
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.390..0.391 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.902..3.904 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.475..0.476 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.691..3.693 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Join  (cost=920.69..1477.90 rows=411 width=44) (actual time=60.669..71.975 rows=4730 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=4993
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..551.24 rows=2472 width=72) (actual time=4.738..12.967 rows=4752 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=4765
                ->  Hash  (cost=914.19..914.19 rows=437 width=36) (actual time=55.911..55.913 rows=2365 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 190kB
                      Buffers: shared hit=228
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..914.19 rows=437 width=36) (actual time=4.872..54.003 rows=2365 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-29'::date) AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true))
                            Rows Removed by Filter: 11
                            Buffers: shared hit=228
  CTE base
    ->  Result  (cost=2511.90..2765.26 rows=218 width=176) (actual time=1755.059..1827.101 rows=2365 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=173827 dirtied=4
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.442..0.472 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.861..3.864 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.664..0.665 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.427..4.429 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Left Join  (cost=2510.86..2759.86 rows=218 width=116) (actual time=1752.188..1819.338 rows=2365 loops=1)
                Hash Cond: (o_1.salesperson_user_id = u.id)
                Buffers: shared hit=173819 dirtied=4
                ->  Hash Left Join  (cost=2490.60..2738.81 rows=218 width=96) (actual time=1750.495..1815.430 rows=2365 loops=1)
                      Hash Cond: (o_1.id = p_1.sales_order_id)
                      Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, true)
                      Buffers: shared hit=173813 dirtied=4
                      ->  Hash Join  (cost=16.97..263.46 rows=655 width=120) (actual time=16.788..22.586 rows=2365 loops=1)
                            Hash Cond: (o_1.customer_id = c.id)
                            Buffers: shared hit=330
                            ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..243.29 rows=1310 width=120) (actual time=4.701..8.408 rows=2365 loops=1)
                                  Index Cond: (company_id = app.current_company_id())
                                  Filter: ($6 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-29'::date))
                                  Rows Removed by Filter: 11
                                  Buffers: shared hit=215
                            ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=12.069..12.071 rows=50 loops=1)
                                  Buckets: 1024  Batches: 1  Memory Usage: 12kB
                                  Buffers: shared hit=115
                                  ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=4.799..11.979 rows=50 loops=1)
                                        Filter: ($8 AND (company_id = app.current_company_id()))
                                        Buffers: shared hit=115
                      ->  Hash  (cost=2471.14..2471.14 rows=200 width=33) (actual time=1733.225..1733.293 rows=2365 loops=1)
                            Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 183kB
                            Buffers: shared hit=173483 dirtied=4
                            ->  Subquery Scan on p_1  (cost=2465.14..2471.14 rows=200 width=33) (actual time=1728.186..1731.894 rows=2365 loops=1)
                                  Buffers: shared hit=173483 dirtied=4
                                  ->  HashAggregate  (cost=2465.14..2469.14 rows=200 width=66) (actual time=1728.183..1731.217 rows=2365 loops=1)
                                        Group Key: f.sales_order_id
                                        Batches: 1  Memory Usage: 1921kB
                                        Buffers: shared hit=173483 dirtied=4
                                        InitPlan 16 (returns $15)
... (225 more plan lines omitted)
```

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **13.87 ms** | Execution Time: **537.23 ms**

```text
Result  (cost=2731.54..2731.80 rows=1 width=101) (actual time=535.255..535.349 rows=1 loops=1)
  Buffers: shared hit=118231
  CTE picked
    ->  Result  (cost=908.59..1465.80 rows=412 width=24) (actual time=68.999..80.184 rows=4752 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=4988
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.290..0.291 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.621..4.623 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.515..0.516 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=6.231..6.234 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Join  (cost=908.59..1465.80 rows=412 width=24) (actual time=67.560..77.506 rows=4752 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=4980
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..551.24 rows=2472 width=40) (actual time=5.118..12.136 rows=4752 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=4765
                ->  Hash  (cost=901.04..901.04 rows=438 width=16) (actual time=62.417..62.421 rows=2376 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 144kB
                      Buffers: shared hit=215
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..901.04 rows=438 width=16) (actual time=7.239..60.882 rows=2376 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=215
  CTE base
    ->  Result  (cost=837.99..1073.61 rows=219 width=184) (actual time=426.708..497.207 rows=2376 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=117307
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.850..0.851 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.624..4.626 rows=1 loops=1)
                  Buffers: shared hit=12
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.690..0.690 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.692..3.693 rows=1 loops=1)
                  Buffers: shared hit=12
          ->  Hash Left Join  (cost=836.95..1072.02 rows=219 width=154) (actual time=424.020..492.636 rows=2376 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=117299
                ->  Hash Join  (cost=16.97..250.32 rows=658 width=128) (actual time=15.535..21.138 rows=2376 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=330
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..230.14 rows=1316 width=128) (actual time=5.160..8.761 rows=2376 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=215
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=10.356..10.359 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=115
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=4.177..10.281 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=115
                ->  Hash  (cost=816.98..816.98 rows=200 width=58) (actual time=407.875..407.915 rows=2376 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 181kB
                      Buffers: shared hit=116969
                      ->  Subquery Scan on p_1  (cost=811.48..816.98 rows=200 width=58) (actual time=403.151..406.774 rows=2376 loops=1)
                            Buffers: shared hit=116969
                            ->  HashAggregate  (cost=811.48..814.98 rows=200 width=58) (actual time=403.147..406.089 rows=2376 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 1921kB
                                  Buffers: shared hit=116969
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..8.24 rows=412 width=16) (actual time=0.004..1.010 rows=4752 loops=1)
                                  ->  Hash Join  (cost=618.35..705.39 rows=2060 width=152) (actual time=382.725..389.399 rows=4752 loops=1)
                                        Hash Cond: (f.order_line_id = p_2.id)
                                        Buffers: shared hit=116969
                                        ->  Hash Left Join  (cost=604.96..617.65 rows=1000 width=160) (actual time=296.669..299.653 rows=4752 loops=1)
... (141 more plan lines omitted)
```


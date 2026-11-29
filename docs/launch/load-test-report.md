# Mosaid Release Bar — Load Test Report

- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16 (standard durability, `fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **614.0 s** (target 600 s)
- **Total HTTP operations:** **3,788** (6.17 ops/s)
- **Total errors:** **94** (100% PostgreSQL `SQLSTATE 57014` 15-second `statement_timeout` -> HTTP 500 `internal`; 0 script/harness errors)
- **Release-bar issues opened:** `#130` (15s timeouts on `stock.items`, `items.list`, `stock.on_hand`), `#129` (`orders.aggregate` 11.7s p95 + DB pool starvation pushing Sign-in & Invoice p95 past `<= 3 s`)
- **Reproduce locally:**
  ```bash
  cd api
  npx tsx tools/release-load.ts --duration-sec 600 --users 10 --db-url "postgres://postgres:postgres@127.0.0.1:55444/mosaid_load" --report ../docs/launch/load-test-report.md
  ```

## Release Bar Targets (`<= 3,000 ms` p95)

| Metric | Observed p95 | Target | Verdict |
| --- | ---: | ---: | --- |
| Sign-in end-to-end (`auth.login` + `me.permissions` + `me.company`) | **8961.9 ms** | <= 3,000 ms | FAIL |
| Invoice creation & posting (`invoices.create` + `invoices.post`) | **3498.4 ms** | <= 3,000 ms | FAIL |
| Full quote -> order -> posted invoice chain | **9181.0 ms** | reference | SLOW |
| HTTP / API errors | **94** | 0 | FAIL |

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,399 |
| Stock movements (`stock_movements`) | 23,575 | 23,737 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 2,288 |
| Sales orders (`sales_orders`) | 2,000 | 2,288 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 2,288 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 619 |
| Payments (`payments`) | 1,750 | 1,870 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:accueil_dashboard` | 191 | 1 | 5859.7 | 11722.0 | 15359.6 |
| `flow:quote_to_posted_invoice` | 288 | 0 | 5474.9 | 9181.0 | 14345.7 |
| `flow:sign_in` | 58 | 0 | 5038.2 | 8961.9 | 13532.7 |
| `flow:invoice_create_and_post` | 288 | 0 | 1726.8 | 3498.4 | 4887.5 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 191 | 0 | 1122.7 | 2209.6 | 4104.3 |
| `auth.login` | 58 | 0 | 3562.2 | 6123.8 | 8542.9 |
| `checks.waiting` | 191 | 0 | 1449.7 | 3177.0 | 4906.5 |
| `customers.list` | 54 | 0 | 913.5 | 3133.4 | 8160.6 |
| `invoices.aggregate` | 191 | 0 | 2188.4 | 4054.0 | 8394.1 |
| `invoices.create` | 288 | 0 | 767.7 | 1952.3 | 3573.4 |
| `invoices.list` | 69 | 0 | 1051.8 | 2586.5 | 5648.2 |
| `invoices.post` | 288 | 0 | 818.8 | 1913.5 | 3540.8 |
| `items.get` | 48 | 0 | 1217.0 | 2594.7 | 3328.3 |
| `items.list` | 30 | 28 | 15727.4 | 20427.8 | 20998.1 |
| `me.company` | 58 | 0 | 1026.1 | 3267.6 | 8376.8 |
| `me.permissions` | 58 | 0 | 1293.9 | 3480.2 | 8498.2 |
| `orders.aggregate` | 191 | 1 | 5857.9 | 11720.0 | 15358.4 |
| `orders.get` | 288 | 0 | 835.4 | 1923.3 | 9285.4 |
| `orders.list` | 66 | 0 | 1746.1 | 2739.6 | 3334.7 |
| `payments.list` | 15 | 0 | 928.2 | 2134.4 | 2134.4 |
| `payments.record` | 120 | 0 | 982.4 | 2854.8 | 3544.0 |
| `purchase_orders.kpis` | 191 | 0 | 1268.9 | 2894.9 | 4695.2 |
| `quotes.accept` | 288 | 0 | 725.3 | 2058.1 | 8302.6 |
| `quotes.create` | 288 | 0 | 900.2 | 2114.5 | 6432.6 |
| `quotes.list` | 37 | 0 | 932.9 | 3359.8 | 8112.7 |
| `quotes.send` | 288 | 0 | 713.3 | 1829.8 | 3395.8 |
| `receipts.draft` | 19 | 0 | 911.6 | 9203.3 | 9203.3 |
| `receipts.post` | 19 | 0 | 761.5 | 1527.4 | 1527.4 |
| `receipts.update` | 19 | 0 | 722.3 | 1795.5 | 1795.5 |
| `stock.items` | 129 | 57 | 7341.6 | 16339.7 | 17532.5 |
| `stock.on_hand` | 17 | 8 | 13457.1 | 18559.2 | 18559.2 |
| `stock.post` | 53 | 0 | 777.6 | 2160.9 | 2423.0 |
| `stock.reorder` | 191 | 0 | 1915.6 | 3591.0 | 8390.9 |
| `stock.transfer` | 45 | 0 | 880.9 | 2311.3 | 3252.8 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 30 | 28 | 15727.4 | 20427.8 | 20998.1 |
| 2 | `stock.on_hand` | 17 | 8 | 13457.1 | 18559.2 | 18559.2 |
| 3 | `stock.items` | 129 | 57 | 7341.6 | 16339.7 | 17532.5 |
| 4 | `orders.aggregate` | 191 | 1 | 5857.9 | 11720.0 | 15358.4 |
| 5 | `receipts.draft` | 19 | 0 | 911.6 | 9203.3 | 9203.3 |
| 6 | `auth.login` | 58 | 0 | 3562.2 | 6123.8 | 8542.9 |
| 7 | `invoices.aggregate` | 191 | 0 | 2188.4 | 4054.0 | 8394.1 |
| 8 | `stock.reorder` | 191 | 0 | 1915.6 | 3591.0 | 8390.9 |
| 9 | `me.permissions` | 58 | 0 | 1293.9 | 3480.2 | 8498.2 |
| 10 | `quotes.list` | 37 | 0 | 932.9 | 3359.8 | 8112.7 |

## Error Samples

- `t+26s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1x"}`
- `t+31s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-2m"}`
- `t+40s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-45"}`
- `t+48s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-56"}`
- `t+52s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-62"}`
- `t+54s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-6g"}`
- `t+59s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-7d"}`
- `t+69s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-95"}`
- `t+71s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-9e"}`
- `t+75s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-a2"}`
- `t+92s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-cl"}`
- `t+93s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ct"}`
- `t+98s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ds"}`
- `t+114s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-gt"}`
- `t+117s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-hp"}`
- `t+118s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-hw"}`
- `t+126s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-jn"}`
- `t+132s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ks"}`
- `t+135s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-lc"}`
- `t+138s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-m5"}`
- `t+141s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-mh"}`
- `t+145s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-n3"}`
- `t+151s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-nv"}`
- `t+155s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ol"}`
- `t+156s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-ow"}`
- `t+185s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-tv"}`
- `t+194s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-vk"}`
- `t+217s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-zc"}`
- `t+219s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-zo"}`
- `t+226s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-10q"}`
- `t+229s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-116"}`
- `t+254s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-15y"}`
- `t+277s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1ab"}`
- `t+279s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1az"}`
- `t+281s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1bj"}`
- `t+296s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1d5"}`
- `t+297s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1dl"}`
- `t+300s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1e9"}`
- `t+318s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1hq"}`
- `t+319s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1hz"}`
- `t+327s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1j1"}`
- `t+336s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1ky"}`
- `t+346s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1mu"}`
- `t+356s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1oq"}`
- `t+357s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1ow"}`
- `t+358s` `stock.on_hand` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1p3"}`
- `t+360s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1ph"}`
- `t+360s` `items.list` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1pi"}`
- `t+362s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1pr"}`
- `t+379s` `stock.items` -> HTTP 500 `internal`: `{"code":"internal","requestId":"req-1rx"}`

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **15.29 ms** | Execution Time: **13411.36 ms**

```text
Sort  (cost=372836.87..372869.37 rows=13000 width=241) (actual time=13284.879..13287.384 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=222062
  InitPlan 1 (returns $0)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.730..5.732 rows=1 loops=1)
          Buffers: shared hit=49
  InitPlan 7 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=16.404..16.406 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 11 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=6.373..6.375 rows=1 loops=1)
          Buffers: shared hit=14
  InitPlan 15 (returns $17)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.154..1.156 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 16 (returns $18)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.589..0.590 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $19)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.658..15.661 rows=1 loops=1)
          Buffers: shared hit=373
  InitPlan 18 (returns $20)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.001..1.002 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 19 (returns $21)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1004.34..371946.49 rows=13000 width=241) (actual time=399.637..13082.536 rows=13000 loops=1)
        One-Time Filter: ($17 = app.current_company_id())
        Buffers: shared hit=222059
        ->  Hash Left Join  (cost=1004.34..2453.99 rows=13000 width=158) (actual time=65.654..199.516 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=13842
              ->  Hash Left Join  (cost=1003.57..2419.08 rows=13000 width=154) (actual time=58.629..166.755 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=13836
                    ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.54..1381.91 rows=13000 width=146) (actual time=0.799..26.033 rows=13000 loops=1)
                          Index Cond: (company_id = app.current_company_id())
                          Buffers: shared hit=454
                    ->  Hash  (cost=921.78..921.78 rows=6500 width=40) (actual time=57.715..57.826 rows=13000 loops=1)
                          Buckets: 16384 (originally 8192)  Batches: 1 (originally 1)  Memory Usage: 1043kB
                          Buffers: shared hit=13382
                          ->  Result  (cost=0.54..921.78 rows=6500 width=40) (actual time=18.501..44.836 rows=13000 loops=1)
                                One-Time Filter: (($18 = app.current_company_id()) AND ($17 = app.current_company_id()))
                                Buffers: shared hit=13382
                                ->  Index Scan using item_catalog_costs_pkey on item_catalog_costs c  (cost=0.54..921.78 rows=6500 width=40) (actual time=16.742..37.858 rows=13000 loops=1)
                                      Index Cond: (company_id = app.current_company_id())
                                      Filter: $19
                                      Buffers: shared hit=13376
              ->  Hash  (cost=0.51..0.51 rows=1 width=36) (actual time=6.921..6.924 rows=0 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=6
                    ->  Result  (cost=0.51..0.51 rows=1 width=36) (actual time=6.919..6.921 rows=0 loops=1)
                          One-Time Filter: (($20 = app.current_company_id()) AND ($17 = app.current_company_id()))
                          Buffers: shared hit=6
                          ->  Seq Scan on item_default_sale_vat v  (cost=0.51..0.51 rows=1 width=36) (actual time=0.011..0.012 rows=0 loops=1)
                                Filter: ($21 AND (company_id = app.current_company_id()))
        SubPlan 6
          ->  Aggregate  (cost=10.49..10.50 rows=1 width=32) (actual time=0.049..0.049 rows=1 loops=13000)
                Buffers: shared hit=64878
                InitPlan 2 (returns $3)
                  ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.702..0.703 rows=1 loops=1)
                        Buffers: shared hit=2
                InitPlan 3 (returns $4)
                  ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=19.444..19.445 rows=1 loops=1)
                        Buffers: shared hit=120
                InitPlan 4 (returns $5)
                  ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.822..0.859 rows=1 loops=1)
                        Buffers: shared hit=2
                InitPlan 5 (returns $6)
                  ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=14.160..14.161 rows=1 loops=1)
                        Buffers: shared hit=18
                ->  Result  (cost=0.29..9.45 rows=1 width=5) (actual time=0.031..0.039 rows=1 loops=13000)
                      One-Time Filter: (($5 = i.company_id) AND ($3 = i.company_id))
                      Buffers: shared hit=64878
                      ->  Nested Loop  (cost=0.29..9.45 rows=1 width=5) (actual time=0.029..0.037 rows=1 loops=13000)
                            Join Filter: (l.location_id = loc.id)
                            Rows Removed by Join Filter: 0
                            Buffers: shared hit=64874
                            ->  Index Scan using stock_levels_key on stock_levels l  (cost=0.29..8.32 rows=1 width=37) (actual time=0.017..0.021 rows=1 loops=13000)
... (42 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **13.30 ms** | Execution Time: **5530.13 ms**

```text
Nested Loop  (cost=1697.88..1697.93 rows=1 width=101) (actual time=5529.446..5529.494 rows=1 loops=1)
  Buffers: shared hit=142293
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=5.276..5.278 rows=1 loops=1)
          Buffers: shared hit=17
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.735..0.739 rows=1 loops=1)
          Buffers: shared hit=2
  CTE base
    ->  Result  (cost=3.78..1696.95 rows=2 width=182) (actual time=25.419..5464.437 rows=2575 loops=1)
          One-Time Filter: (($6 = app.current_company_id()) AND ($5 = app.current_company_id()) AND ($4 = app.current_company_id()) AND ($2 = app.current_company_id()))
          Buffers: shared hit=142268
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.423..0.424 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.404..4.405 rows=1 loops=1)
                  Buffers: shared hit=18
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.621..0.622 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=2.975..2.977 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.504..0.505 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.691..4.692 rows=1 loops=1)
                  Buffers: shared hit=18
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.741..0.742 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Nested Loop Left Join  (cost=1.96..1695.12 rows=2 width=154) (actual time=17.379..5449.259 rows=2575 loops=1)
                Buffers: shared hit=142250
                ->  Nested Loop  (cost=0.82..1691.70 rows=2 width=134) (actual time=12.549..3562.112 rows=2575 loops=1)
                      Join Filter: (u.id = i.base_unit_id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=116498
                      ->  Seq Scan on units u  (cost=0.00..2.05 rows=4 width=36) (actual time=0.376..1.017 rows=4 loops=1)
                            Filter: (company_id = app.current_company_id())
                            Buffers: shared hit=9
                      ->  Materialize  (cost=0.82..1689.53 rows=2 width=162) (actual time=3.042..887.988 rows=2575 loops=4)
                            Buffers: shared hit=116489
                            ->  Nested Loop  (cost=0.82..1689.52 rows=2 width=162) (actual time=12.157..3530.212 rows=2575 loops=1)
                                  Buffers: shared hit=116489
                                  ->  Nested Loop  (cost=0.54..1672.38 rows=2 width=88) (actual time=10.151..224.896 rows=19399 loops=1)
                                        Join Filter: (l.location_id = loc.id)
                                        Rows Removed by Join Filter: 58197
                                        Buffers: shared hit=19494
                                        ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1670.10 rows=10 width=69) (actual time=4.960..132.213 rows=19399 loops=1)
                                              Index Cond: (company_id = app.current_company_id())
                                              Filter: ((location_id <> ALL ($3)) AND (qty_base > '0'::numeric))
                                              Buffers: shared hit=19467
                                        ->  Materialize  (cost=0.00..2.13 rows=1 width=51) (actual time=0.000..0.001 rows=4 loops=19399)
                                              Buffers: shared hit=27
                                              ->  Nested Loop  (cost=0.00..2.13 rows=1 width=51) (actual time=5.177..5.524 rows=4 loops=1)
                                                    Buffers: shared hit=27
                                                    ->  CTE Scan on lf lf_1  (cost=0.00..0.02 rows=1 width=0) (actual time=0.002..0.008 rows=1 loops=1)
                                                    ->  Seq Scan on locations loc  (cost=0.00..2.10 rows=1 width=51) (actual time=5.170..5.506 rows=4 loops=1)
                                                          Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                                                          Buffers: shared hit=27
                                  ->  Index Scan using items_pkey on items i  (cost=0.29..8.57 rows=1 width=90) (actual time=0.169..0.169 rows=0 loops=19399)
                                        Index Cond: (id = l.item_id)
                                        Filter: ((company_id = app.current_company_id()) AND ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0)))
                                        Rows Removed by Filter: 1
                                        Buffers: shared hit=96995
                ->  Result  (cost=0.12..1.20 rows=1 width=68) (actual time=0.729..0.729 rows=0 loops=2575)
                      One-Time Filter: (($8 = app.current_company_id()) AND ($6 = app.current_company_id()) AND ($5 = app.current_company_id()) AND ($4 = app.current_company_id()) AND ($2 = app.current_company_id()))
                      Buffers: shared hit=25752
                      ->  Index Scan using batches_pkey on batches b  (cost=0.12..1.20 rows=1 width=68) (actual time=0.002..0.002 rows=0 loops=2575)
                            Index Cond: (id = l.batch_id)
                            Filter: (company_id = app.current_company_id())
  InitPlan 11 (returns $12)
    ->  Aggregate  (cost=0.04..0.06 rows=1 width=4) (actual time=5487.554..5487.556 rows=1 loops=1)
          Buffers: shared hit=142268
          ->  CTE Scan on base  (cost=0.00..0.04 rows=2 width=0) (actual time=25.793..5481.711 rows=2575 loops=1)
                Buffers: shared hit=142268
  InitPlan 12 (returns $13)
    ->  Aggregate  (cost=0.04..0.06 rows=1 width=32) (actual time=1.375..1.376 rows=1 loops=1)
... (37 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **10.38 ms** | Execution Time: **16584.85 ms**

```text
CTE Scan on g  (cost=793473.76..793473.78 rows=1 width=101) (actual time=16569.124..16569.208 rows=1 loops=1)
  Buffers: shared hit=351877
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=3546.963..3546.965 rows=1 loops=1)
          Buffers: shared hit=17
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=225.937..226.026 rows=250 loops=1)
          Buffers: shared hit=20012
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE kept
    ->  Result  (cost=4.96..787534.12 rows=13000 width=178) (actual time=301.667..12754.632 rows=13000 loops=1)
          One-Time Filter: (($43 = app.current_company_id()) AND ($42 = app.current_company_id()))
          Buffers: shared hit=351860
          InitPlan 14 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=12.971..12.973 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 19 (returns $21)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.103..3.104 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 20 (returns $22)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=6.215..6.217 rows=1 loops=1)
                  Buffers: shared hit=29
          InitPlan 25 (returns $28)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.475..3.477 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 29 (returns $33)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.349..3.351 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 36 (returns $42)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.603..0.604 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 37 (returns $43)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.517..0.518 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=3.14..1454.80 rows=13000 width=129) (actual time=1.405..82.027 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=463
                ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.54..1381.91 rows=13000 width=125) (actual time=0.540..31.666 rows=13000 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: active
                      Buffers: shared hit=454
                ->  Hash  (cost=2.05..2.05 rows=4 width=36) (actual time=0.829..0.831 rows=4 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 9kB
                      Buffers: shared hit=9
                      ->  Seq Scan on units u  (cost=0.00..2.05 rows=4 width=36) (actual time=0.523..0.810 rows=4 loops=1)
                            Filter: (company_id = app.current_company_id())
                            Buffers: shared hit=9
          SubPlan 6
            ->  Aggregate  (cost=8.84..8.85 rows=1 width=32) (actual time=0.029..0.029 rows=1 loops=13000)
                  Buffers: shared hit=45407
                  InitPlan 4 (returns $5)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.448..0.449 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $6)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=7.042..7.043 rows=1 loops=1)
                          Buffers: shared hit=18
                  ->  Result  (cost=0.29..8.32 rows=1 width=5) (actual time=0.018..0.021 rows=1 loops=13000)
                        One-Time Filter: ($5 = i.company_id)
                        Buffers: shared hit=45407
                        ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.29..8.32 rows=1 width=5) (actual time=0.016..0.018 rows=1 loops=13000)
                              Index Cond: ((company_id = i.company_id) AND (item_id = i.id))
                              Filter: (location_id <> ALL ($6))
                              Buffers: shared hit=45405
          SubPlan 11
            ->  Aggregate  (cost=10.49..10.50 rows=1 width=32) (actual time=0.033..0.033 rows=1 loops=13000)
                  Buffers: shared hit=64776
                  InitPlan 7 (returns $9)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.521..0.522 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 8 (returns $10)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.565..4.566 rows=1 loops=1)
                          Buffers: shared hit=18
                  InitPlan 9 (returns $11)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.483..0.484 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 10 (returns $12)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=4.019..4.020 rows=1 loops=1)
                          Buffers: shared hit=18
                  ->  Result  (cost=0.29..9.45 rows=1 width=5) (actual time=0.024..0.029 rows=1 loops=13000)
... (126 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **49.68 ms** | Execution Time: **2786.11 ms**

```text
Result  (cost=3502.67..3502.93 rows=1 width=69) (actual time=2773.689..2773.798 rows=1 loops=1)
  Buffers: shared hit=149465
  CTE picked
    ->  Result  (cost=797.20..1347.68 rows=392 width=26) (actual time=218.954..249.844 rows=4554 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=4784
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.707..0.709 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=29.260..29.263 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=10.789..10.790 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=18.413..18.417 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Hash Join  (cost=796.16..1345.66 rows=392 width=44) (actual time=206.050..234.869 rows=4554 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=4776
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..543.83 rows=2362 width=72) (actual time=30.439..43.207 rows=4576 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=4587
                ->  Hash  (cost=790.43..790.43 rows=375 width=36) (actual time=175.579..175.583 rows=2277 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 184kB
                      Buffers: shared hit=189
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..790.43 rows=375 width=36) (actual time=20.120..172.295 rows=2277 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-29'::date) AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true))
                            Rows Removed by Filter: 11
                            Buffers: shared hit=189
  CTE base
    ->  Result  (cost=1857.35..2114.92 rows=188 width=176) (actual time=2644.545..2740.994 rows=2277 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=149448
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=1.351..1.352 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.692..15.693 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.886..0.887 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=15.766..15.768 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Nested Loop Left Join  (cost=1856.31..2110.12 rows=188 width=116) (actual time=2629.096..2717.742 rows=2277 loops=1)
                Join Filter: (u.id = o_1.salesperson_user_id)
                Rows Removed by Join Filter: 1218
                Buffers: shared hit=149440
                ->  Hash Left Join  (cost=1855.81..2074.10 rows=188 width=96) (actual time=2627.417..2712.447 rows=2277 loops=1)
                      Hash Cond: (o_1.id = p_1.sales_order_id)
                      Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, true)
                      Buffers: shared hit=149434
                      ->  Hash Join  (cost=16.97..233.78 rows=563 width=120) (actual time=52.702..59.129 rows=2277 loops=1)
                            Hash Cond: (o_1.customer_id = c.id)
                            Buffers: shared hit=293
                            ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..214.13 rows=1126 width=120) (actual time=16.662..20.928 rows=2277 loops=1)
                                  Index Cond: (company_id = app.current_company_id())
                                  Filter: ($6 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-29'::date))
                                  Rows Removed by Filter: 11
                                  Buffers: shared hit=176
                            ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=36.018..36.020 rows=50 loops=1)
                                  Buckets: 1024  Batches: 1  Memory Usage: 12kB
                                  Buffers: shared hit=117
                                  ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=16.561..35.821 rows=50 loops=1)
                                        Filter: ($8 AND (company_id = app.current_company_id()))
                                        Buffers: shared hit=117
                      ->  Hash  (cost=1836.34..1836.34 rows=200 width=33) (actual time=2574.216..2574.281 rows=2277 loops=1)
                            Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 177kB
                            Buffers: shared hit=149141
                            ->  Subquery Scan on p_1  (cost=1830.34..1836.34 rows=200 width=33) (actual time=2569.026..2572.930 rows=2277 loops=1)
                                  Buffers: shared hit=149141
                                  ->  HashAggregate  (cost=1830.34..1834.34 rows=200 width=66) (actual time=2569.021..2572.202 rows=2277 loops=1)
                                        Group Key: f.sales_order_id
                                        Batches: 1  Memory Usage: 1921kB
                                        Buffers: shared hit=149141
... (197 more plan lines omitted)
```

### `invoices.aggregate` — invoices.aggregate (12-month Accueil SalesPanel sales HT)

- Planning Time: **5.57 ms** | Execution Time: **366.95 ms**

```text
Result  (cost=693.71..693.97 rows=1 width=69) (actual time=366.575..366.596 rows=1 loops=1)
  Buffers: shared hit=11454
  CTE keyed
    ->  Result  (cost=2.21..693.49 rows=1 width=152) (actual time=11.915..348.749 rows=2277 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=11437
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.471..0.472 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.211..5.213 rows=1 loops=1)
                  Buffers: shared hit=14
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.617..0.619 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.650..3.651 rows=1 loops=1)
                  Buffers: shared hit=14
          ->  Nested Loop  (cost=1.18..692.42 rows=1 width=40) (actual time=9.904..334.956 rows=2277 loops=1)
                Buffers: shared hit=11429
                ->  Index Scan using invoices_customer_idx on invoices i  (cost=0.53..683.50 rows=1 width=72) (actual time=5.826..19.152 rows=2277 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($1 AND (kind = ANY ('{invoice,credit_note}'::app.receivable_kind[])) AND (COALESCE(invoice_date, (created_at)::date) >= '2025-12-01'::date) AND (COALESCE(invoice_date, (created_at)::date) <= '2026-11-29'::date) AND ((status)::text = ANY ('{posted}'::text[])))
                      Rows Removed by Filter: 11
                      Buffers: shared hit=2307
                ->  Index Scan using customers_pkey on customers c  (cost=0.14..8.41 rows=1 width=32) (actual time=0.137..0.137 rows=1 loops=2277)
                      Index Cond: (id = i.customer_id)
                      Filter: ($3 AND (company_id = app.current_company_id()))
                      Buffers: shared hit=9122
  CTE cells
    ->  HashAggregate  (cost=0.04..0.07 rows=1 width=156) (actual time=358.862..358.886 rows=12 loops=1)
          Group Key: keyed.rk, keyed.rl, keyed.ck, keyed.cl
          Batches: 1  Memory Usage: 24kB
          Buffers: shared hit=11437
          ->  CTE Scan on keyed  (cost=0.00..0.02 rows=1 width=152) (actual time=11.921..352.741 rows=2277 loops=1)
                Buffers: shared hit=11437
  InitPlan 7 (returns $7)
    ->  Aggregate  (cost=0.02..0.04 rows=1 width=4) (actual time=358.925..358.926 rows=1 loops=1)
          Buffers: shared hit=11437
          ->  CTE Scan on cells  (cost=0.00..0.02 rows=1 width=0) (actual time=358.868..358.910 rows=12 loops=1)
                Buffers: shared hit=11437
  InitPlan 8 (returns $8)
    ->  Aggregate  (cost=0.04..0.05 rows=1 width=32) (actual time=0.246..0.249 rows=1 loops=1)
          ->  Limit  (cost=0.03..0.04 rows=1 width=156) (actual time=0.071..0.078 rows=12 loops=1)
                ->  Sort  (cost=0.03..0.04 rows=1 width=156) (actual time=0.068..0.071 rows=12 loops=1)
                      Sort Key: cells_1.rl, cells_1.rk, cells_1.cl, cells_1.ck
                      Sort Method: quicksort  Memory: 25kB
                      ->  CTE Scan on cells cells_1  (cost=0.00..0.02 rows=1 width=156) (actual time=0.002..0.005 rows=12 loops=1)
  InitPlan 9 (returns $9)
    ->  Aggregate  (cost=0.04..0.06 rows=1 width=32) (actual time=1.230..1.231 rows=1 loops=1)
          ->  CTE Scan on keyed keyed_1  (cost=0.00..0.02 rows=1 width=24) (actual time=0.001..0.487 rows=2277 loops=1)
Planning:
  Buffers: shared hit=57
Planning Time: 5.568 ms
Execution Time: 366.955 ms
```

## Takeaways & Root-Cause Summary

1. **Catalog & stock list queries exceed the 15 s `statement_timeout` (`SQLSTATE 57014`) on 13,000 products (#130):**
   - `stock.items` (57/129 errors, 44.2% failure rate, **16.58 s solo** / **351,877 buffers**): evaluates 7 correlated per-row subplans (`stock_levels` total & usable qty, `item_costs`, `item_sale_prices`, `app.item_sale_price_now()`, `item_default_sale_vat`, `app.low_stock_items()`) across all 13,000 items *before* applying the 40-row page slice. Pre-aggregating `stock_levels` in a single grouped CTE (or deferring enrichment to the 40-row `page` CTE when not sorting/filtering by stock/value) will eliminate the 13,000-loop scans.
   - `items.list` (28/30 errors, 93.3% failure rate, **13.41 s solo** / **222,062 buffers**): unpaginated full-table read with 13,000-loop correlated subqueries; still called directly by `web/src/apps/inventaire/receipt-lots.ts`.
   - `stock.on_hand` (8/17 errors, 47.1% failure rate, **5.53 s solo** / **142,293 buffers**): RLS filter `location_id <> ALL ($3)` causes PostgreSQL to underestimate `stock_levels` cardinality (`est=10` vs `actual=19,399`), picking Nested Loops into `items_pkey` (19,399 probes = 96,995 buffers) and `batches_pkey` (2,575 probes = 25,752 buffers) before pagination.
2. **Accueil `orders.aggregate` scans 149k buffers and triggers 15 s timeouts under 10-user load (#129):**
   - `orders.aggregate` (1/191 timed out, **5.86 s p50 / 11.72 s p95**, **2.79 s solo** / **149,465 buffers**): passes all 4,554 trailing-12-month order line IDs into `app.order_line_invoicing(uuid[])` and re-aggregates `invoice_lines` / `delivery_return_lines` on every Accueil load, pushing `flow:accueil_dashboard` to **11.72 s p95**.
   - `invoices.aggregate` (**4.05 s p95**, **367 ms solo** / **11,454 buffers**): Nested Loop probes `customers_pkey` 2,277 times even when grouping by month with no customer filter.
3. **DB connection pool starvation (`DB_POOL_MAX=10`) + scrypt CPU contention breach both `<= 3 s` p95 targets (#129):**
   - `flow:sign_in` reached **8,961.9 ms p95** (`auth.login` 6,123.8 ms p95; trivial lookups `me.permissions` 3,480.2 ms p95 and `me.company` 3,267.6 ms p95).
   - `flow:invoice_create_and_post` reached **3,498.4 ms p95** (`invoices.create` 1,952.3 ms p95, `invoices.post` 1,913.5 ms p95, **0 errors across 288 full quote->order->invoice chains**).
   - Once the 5–16 s catalog/stock/aggregate queries (#130, #129) stop monopolizing all 10 `pgPool` slots, lightweight auth reads and transactional invoice writes should drop comfortably below the `<= 3,000 ms` p95 release bar.



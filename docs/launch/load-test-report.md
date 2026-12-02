# Mosaid Release Bar — Load Test Report

- Tested checkout `632936fe85620f6f54926e4ccd7c78a606f162fe` on 2026-11-30T10:08:27.313Z.
- The measured product and migrations are from main `63157507296945dae304de2c404e1e560902f5fe`, including #170 and #187.
- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.
- **Company (synthetic):** `Atelier Charge Essai SARL`
- **Environment:** Local PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) (`fsync=on`), local Fastify API (`buildServer` + `pgPool`, `dbPoolMax=10`) on `http://127.0.0.1:18080`, real production scrypt PIN hashing (`N=32768`)
- **Workload:** 10 concurrent simulated users over **600.5 s** (target 600 s)
- **Total HTTP operations:** **15,039** (25.04 ops/s)
- **Total errors:** **0**

## Release Bar Targets (`<= 3,000 ms` p95)

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `flow:sign_in` | 243 | 0 | 1914.7 | ≤ 3,000 ms, zero errors | PASS |
| `flow:invoice_create_and_post` | 1094 | 0 | 1266.5 | ≤ 3,000 ms, zero errors | PASS |
| `flow:accueil_dashboard` | 817 | 0 | 1664.1 | ≤ 3,000 ms, zero errors | PASS |
| `orders.aggregate` | 817 | 0 | 1597.8 | ≤ 3,000 ms, zero errors | PASS |
| `stock.items` | 486 | 0 | 2058.5 | zero errors | PASS |
| `items.list` | 66 | 0 | 2910.8 | zero errors | PASS |
| `stock.on_hand` | 69 | 0 | 1729.7 | zero errors | PASS |
| All HTTP operations | 15039 | 0 | — | zero errors | PASS |
| Composite flow errors | — | 0 | — | zero errors | PASS |

## Additional operation targets from #129

For a single exit code covering the release bar, every #129 operation target and all #130 inventory reads, run `npm run test:release-load -- --verify-issues`. Each required operation must be observed and error-free.

| Scenario | Calls | Errors | p95 (ms) | Required | Result |
| --- | ---: | ---: | ---: | --- | --- |
| `auth.login` | 243 | 0 | 1222.3 | ≤ 3,000 ms, zero errors | PASS |
| `invoices.aggregate` | 817 | 0 | 859.5 | ≤ 3,000 ms, zero errors | PASS |
| `stock.reorder` | 817 | 0 | 1478.9 | ≤ 3,000 ms, zero errors | PASS |
| `me.permissions` | 243 | 0 | 666.8 | < 200 ms, zero errors | FAIL |
| `me.company` | 243 | 0 | 721.5 | < 200 ms, zero errors | FAIL |

All nine release checks passed. The **486 + 66 + 69 = 621** inventory reads from #130 completed without errors. The strict command exited **1** because permissions and company exceeded #129’s 200 ms p95 limit.

The [preceding run on main `a0d78a56`](https://github.com/mrdata007/mosaid/blob/f70d1e732a144d90c9f147b2b0633b6dd1acd709/docs/launch/load-test-report.md) completed **8,635 operations with zero errors** and missed the sign-in limit at **3,071.5 ms**. The [run on main `b04adcaf`](https://github.com/mrdata007/mosaid/blob/eeb0a0edb8a10389116409eb0836eec13a86129c/docs/launch/load-test-report.md) completed **11,856 operations with zero errors** and passed the sign-in limit at **2,937.7 ms**. Both runs also missed the two bootstrap limits. The [pre-fix main baseline](https://github.com/mrdata007/mosaid/blob/beb7df172585db1ec25f55684beb4f4557abcb19/docs/launch/load-test-report.md) recorded **113 HTTP errors in 5,019 operations**.

The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.

## Seeded Dataset Counts (Verified from SQL)

| Entity | Seeded (Before Load) | After Load Run |
| --- | ---: | ---: |
| Products (`items`) | 13,000 | 13,000 |
| Stock levels (`stock_levels`) | 19,375 | 19,475 |
| Stock movements (`stock_movements`) | 23,575 | 24,271 |
| Customers (`customers`) | 50 | 50 |
| Suppliers (`suppliers`) | 15 | 15 |
| Quotes (`quotes`) | 2,000 | 3,094 |
| Sales orders (`sales_orders`) | 2,000 | 3,094 |
| Delivery notes (`delivery_notes`) | 1,500 | 1,500 |
| Invoices (`invoices`) | 2,000 | 3,094 |
| Purchase orders (`purchase_orders`) | 400 | 400 |
| Receipts (`receipts`) | 600 | 685 |
| Payments (`payments`) | 1,750 | 2,240 |

## Composite End-to-End Flows

| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `flow:quote_to_posted_invoice` | 1094 | 0 | 1764.6 | 3479.7 | 7822.0 |
| `flow:sign_in` | 243 | 0 | 814.3 | 1914.7 | 5222.6 |
| `flow:accueil_dashboard` | 817 | 0 | 968.6 | 1664.1 | 2643.9 |
| `flow:invoice_create_and_post` | 1094 | 0 | 571.4 | 1266.5 | 3250.7 |

## All Operations Latency Table

| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `accounting.dashboard` | 817 | 0 | 423.5 | 899.1 | 1904.1 |
| `auth.login` | 243 | 0 | 565.9 | 1222.3 | 3289.7 |
| `checks.waiting` | 817 | 0 | 387.0 | 916.3 | 2000.4 |
| `customers.list` | 176 | 0 | 331.3 | 1035.1 | 1642.9 |
| `invoices.aggregate` | 817 | 0 | 389.0 | 859.5 | 1700.2 |
| `invoices.create` | 1094 | 0 | 263.5 | 731.8 | 1931.4 |
| `invoices.list` | 245 | 0 | 435.0 | 895.9 | 1702.9 |
| `invoices.post` | 1094 | 0 | 264.0 | 702.2 | 2217.4 |
| `items.get` | 168 | 0 | 787.3 | 1475.4 | 2009.0 |
| `items.list` | 66 | 0 | 1504.3 | 2910.8 | 4558.3 |
| `me.company` | 243 | 0 | 222.4 | 721.5 | 2328.7 |
| `me.permissions` | 243 | 0 | 182.3 | 666.8 | 2311.3 |
| `orders.aggregate` | 817 | 0 | 959.0 | 1597.8 | 2642.4 |
| `orders.get` | 1094 | 0 | 373.5 | 897.6 | 1924.7 |
| `orders.list` | 262 | 0 | 1409.3 | 2105.7 | 3514.7 |
| `payments.list` | 63 | 0 | 302.9 | 711.6 | 1611.3 |
| `payments.record` | 490 | 0 | 285.1 | 799.9 | 1725.7 |
| `purchase_orders.kpis` | 817 | 0 | 425.6 | 949.4 | 1852.1 |
| `quotes.accept` | 1094 | 0 | 172.8 | 613.6 | 1896.6 |
| `quotes.create` | 1094 | 0 | 301.5 | 851.5 | 1847.0 |
| `quotes.list` | 151 | 0 | 416.8 | 940.2 | 2106.2 |
| `quotes.send` | 1094 | 0 | 177.6 | 645.2 | 2039.3 |
| `receipts.draft` | 85 | 0 | 242.2 | 693.0 | 1199.4 |
| `receipts.post` | 85 | 0 | 274.7 | 637.7 | 1525.0 |
| `receipts.update` | 85 | 0 | 202.9 | 658.7 | 1250.6 |
| `stock.items` | 486 | 0 | 1243.1 | 2058.5 | 3723.9 |
| `stock.on_hand` | 69 | 0 | 799.5 | 1729.7 | 2396.0 |
| `stock.post` | 215 | 0 | 223.8 | 668.5 | 1883.5 |
| `stock.reorder` | 817 | 0 | 743.5 | 1478.9 | 2394.6 |
| `stock.transfer` | 198 | 0 | 223.7 | 702.3 | 1848.7 |

## Top 10 Slowest Operations (by p95)

| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `items.list` | 66 | 0 | 1504.3 | 2910.8 | 4558.3 |
| 2 | `orders.list` | 262 | 0 | 1409.3 | 2105.7 | 3514.7 |
| 3 | `stock.items` | 486 | 0 | 1243.1 | 2058.5 | 3723.9 |
| 4 | `stock.on_hand` | 69 | 0 | 799.5 | 1729.7 | 2396.0 |
| 5 | `orders.aggregate` | 817 | 0 | 959.0 | 1597.8 | 2642.4 |
| 6 | `stock.reorder` | 817 | 0 | 743.5 | 1478.9 | 2394.6 |
| 7 | `items.get` | 168 | 0 | 787.3 | 1475.4 | 2009.0 |
| 8 | `auth.login` | 243 | 0 | 565.9 | 1222.3 | 3289.7 |
| 9 | `customers.list` | 176 | 0 | 331.3 | 1035.1 | 1642.9 |
| 10 | `purchase_orders.kpis` | 817 | 0 | 425.6 | 949.4 | 1852.1 |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations

### `items.list` — items.list (unpaged full 13k catalog)

- Planning Time: **19.24 ms** | Execution Time: **556.32 ms**

```text
Sort  (cost=9211.34..9243.84 rows=13000 width=241) (actual time=551.288..553.629 rows=13000 loops=1)
  Sort Key: i.code
  Sort Method: quicksort  Memory: 3375kB
  Buffers: shared hit=34063
  CTE usable
    ->  GroupAggregate  (cost=2.34..1617.28 rows=5 width=48) (actual time=26.301..152.263 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=20026
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=9.204..9.206 rows=1 loops=1)
                  Buffers: shared hit=292
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.245..0.246 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=7.444..7.445 rows=1 loops=1)
                  Buffers: shared hit=122
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.297..0.298 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=7.460..7.460 rows=1 loops=1)
                  Buffers: shared hit=20
          ->  Result  (cost=1.04..1615.90 rows=5 width=21) (actual time=26.244..114.560 rows=19475 loops=1)
                One-Time Filter: ($0 AND ($3 = app.current_company_id()) AND ($1 = app.current_company_id()))
                Buffers: shared hit=20026
                ->  Nested Loop  (cost=1.04..1615.90 rows=5 width=21) (actual time=15.872..95.709 rows=19475 loops=1)
                      Join Filter: (l.location_id = loc.id)
                      Rows Removed by Join Filter: 6475
                      Buffers: shared hit=19726
                      ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1612.98 rows=20 width=37) (actual time=7.784..64.838 rows=19475 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: (location_id <> ALL ($2))
                            Buffers: shared hit=19701
                      ->  Materialize  (cost=0.00..2.12 rows=1 width=16) (actual time=0.001..0.001 rows=1 loops=19475)
                            Buffers: shared hit=25
                            ->  Seq Scan on locations loc  (cost=0.00..2.11 rows=1 width=16) (actual time=8.075..8.407 rows=2 loops=1)
                                  Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                                  Buffers: shared hit=25
  CTE mode
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.823..4.824 rows=1 loops=1)
          Buffers: shared hit=213
  InitPlan 8 (returns $7)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=12.378..12.380 rows=1 loops=1)
          Buffers: shared hit=17
  InitPlan 9 (returns $8)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.662..4.664 rows=1 loops=1)
          Buffers: shared hit=16
  InitPlan 10 (returns $9)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.763..4.764 rows=1 loops=1)
          Buffers: shared hit=16
  InitPlan 11 (returns $10)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.623..0.624 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 12 (returns $11)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.921..0.922 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 13 (returns $12)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=13.635..13.636 rows=1 loops=1)
          Buffers: shared hit=137
  InitPlan 14 (returns $13)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=3.188..3.189 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 15 (returns $14)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.559..4.560 rows=1 loops=1)
          Buffers: shared hit=16
  InitPlan 16 (returns $15)
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.860..0.861 rows=1 loops=1)
          Buffers: shared hit=2
  InitPlan 17 (returns $16)
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (never executed)
  ->  Result  (cost=1497.79..6702.89 rows=13000 width=241) (actual time=319.842..455.152 rows=13000 loops=1)
        One-Time Filter: ($10 = app.current_company_id())
        Buffers: shared hit=34060
        ->  Hash Left Join  (cost=1497.79..3160.39 rows=13000 width=188) (actual time=296.815..400.710 rows=13000 loops=1)
              Hash Cond: (i.id = v.item_id)
              Buffers: shared hit=34007
              ->  Hash Left Join  (cost=1497.02..3125.48 rows=13000 width=200) (actual time=294.272..389.427 rows=13000 loops=1)
                    Hash Cond: (i.id = c.item_id)
                    Buffers: shared hit=34001
... (50 more plan lines omitted)
```

### `orders.list` — orders.list (page 0, limit 40, over 2k+ orders)

- Planning Time: **14.30 ms** | Execution Time: **543.05 ms**

```text
Result  (cost=3504.83..3505.09 rows=1 width=101) (actual time=540.526..540.593 rows=1 loops=1)
  Buffers: shared hit=150539
  CTE picked
    ->  Result  (cost=1173.84..1895.58 rows=530 width=24) (actual time=80.096..95.513 rows=6188 loops=1)
          One-Time Filter: (($2 = app.current_company_id()) AND ($0 = app.current_company_id()))
          Buffers: shared hit=6702
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.653..0.654 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.224..5.225 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.846..0.847 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.474..4.475 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Hash Join  (cost=1173.84..1895.58 rows=530 width=24) (actual time=76.576..90.656 rows=6188 loops=1)
                Hash Cond: (l.sales_order_id = o.id)
                Buffers: shared hit=6694
                ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..713.92 rows=3179 width=40) (actual time=5.972..15.691 rows=6188 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: $1
                      Buffers: shared hit=6209
                ->  Hash  (cost=1164.72..1164.72 rows=563 width=16) (actual time=70.589..70.591 rows=3094 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 178kB
                      Buffers: shared hit=485
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..1164.72 rows=563 width=16) (actual time=5.538..68.544 rows=3094 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: ($3 AND app._order_list_match((status)::text, created_by, year, number, NULL::text, NULL::boolean, '{}'::text[], NULL::text, NULL::text, false))
                            Buffers: shared hit=485
  CTE base
    ->  Result  (cost=1059.94..1370.48 rows=281 width=184) (actual time=439.877..513.176 rows=3094 loops=1)
          One-Time Filter: (($7 = app.current_company_id()) AND ($5 = app.current_company_id()))
          Buffers: shared hit=149575
          InitPlan 6 (returns $5)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.245..0.246 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=2.138..2.139 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.227..0.227 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.661..3.662 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Hash Left Join  (cost=1058.90..1368.73 rows=281 width=154) (actual time=438.819..510.019 rows=3094 loops=1)
                Hash Cond: (o_1.id = p_1.sales_order_id)
                Filter: app._order_list_match((o_1.status)::text, o_1.created_by, o_1.year, o_1.number, c.name, COALESCE(p_1.any_left, false), '{}'::text[], NULL::text, NULL::text, false)
                Buffers: shared hit=149567
                ->  Hash Join  (cost=16.97..324.58 rows=844 width=128) (actual time=13.263..19.643 rows=3094 loops=1)
                      Hash Cond: (o_1.customer_id = c.id)
                      Buffers: shared hit=545
                      ->  Index Scan using sales_orders_salesperson_idx on sales_orders o_1  (cost=0.53..303.33 rows=1689 width=128) (actual time=2.456..6.713 rows=3094 loops=1)
                            Index Cond: (company_id = app.current_company_id())
                            Filter: $6
                            Buffers: shared hit=426
                      ->  Hash  (cost=16.12..16.12 rows=25 width=48) (actual time=10.788..10.793 rows=50 loops=1)
                            Buckets: 1024  Batches: 1  Memory Usage: 12kB
                            Buffers: shared hit=119
                            ->  Seq Scan on customers c  (cost=0.00..16.12 rows=25 width=48) (actual time=4.808..10.717 rows=50 loops=1)
                                  Filter: ($8 AND (company_id = app.current_company_id()))
                                  Buffers: shared hit=119
                ->  Hash  (cost=1038.93..1038.93 rows=200 width=58) (actual time=425.043..425.071 rows=3094 loops=1)
                      Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 226kB
                      Buffers: shared hit=149022
                      ->  Subquery Scan on p_1  (cost=1033.43..1038.93 rows=200 width=58) (actual time=418.377..423.501 rows=3094 loops=1)
                            Buffers: shared hit=149022
                            ->  HashAggregate  (cost=1033.43..1036.93 rows=200 width=58) (actual time=418.374..422.424 rows=3094 loops=1)
                                  Group Key: f.sales_order_id
                                  Batches: 1  Memory Usage: 2433kB
                                  Buffers: shared hit=149022
                                  InitPlan 10 (returns $9)
                                    ->  CTE Scan on picked p  (cost=0.00..10.60 rows=530 width=16) (actual time=0.001..0.866 rows=6188 loops=1)
                                  ->  Hash Join  (cost=789.02..896.96 rows=2650 width=152) (actual time=389.768..399.595 rows=6188 loops=1)
                                        Hash Cond: (f.order_line_id = p_2.id)
                                        Buffers: shared hit=149022
                                        ->  Hash Left Join  (cost=771.80..784.48 rows=1000 width=160) (actual time=286.595..291.220 rows=6188 loops=1)
... (141 more plan lines omitted)
```

### `stock.items` — stock.items (active list page 0, limit 40, on 13k items)

- Planning Time: **5.55 ms** | Execution Time: **441.56 ms**

```text
CTE Scan on g  (cost=11661.92..11661.94 rows=1 width=101) (actual time=440.410..440.462 rows=1 loops=1)
  Buffers: shared hit=40987
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=3.115..3.116 rows=1 loops=1)
          Buffers: shared hit=19
  CTE low
    ->  Function Scan on low_stock_items s  (cost=0.25..10.25 rows=1000 width=16) (actual time=88.108..88.187 rows=250 loops=1)
          Buffers: shared hit=20150
  CTE sq
    ->  Result  (cost=0.00..0.01 rows=1 width=64) (never executed)
  CTE quantities
    ->  GroupAggregate  (cost=1.06..1616.88 rows=20 width=80) (actual time=5.276..74.057 rows=13000 loops=1)
          Group Key: l.item_id
          Buffers: shared hit=19636
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.491..0.492 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=1.897..1.898 rows=1 loops=1)
                  Buffers: shared hit=20
          ->  Result  (cost=0.54..1612.98 rows=20 width=37) (actual time=2.851..38.144 rows=19475 loops=1)
                One-Time Filter: ($6 = app.current_company_id())
                Buffers: shared hit=19603
                ->  Index Scan using stock_levels_company_idx on stock_levels l  (cost=0.54..1612.98 rows=20 width=37) (actual time=2.114..31.592 rows=19475 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: (location_id <> ALL ($7))
                      Buffers: shared hit=19599
          SubPlan 6
            ->  Result  (cost=0.77..2.88 rows=1 width=16) (actual time=2.244..2.393 rows=3 loops=1)
                  One-Time Filter: ($3 = app.current_company_id())
                  Buffers: shared hit=33
                  InitPlan 4 (returns $3)
                    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.177..0.178 rows=1 loops=1)
                          Buffers: shared hit=2
                  InitPlan 5 (returns $4)
                    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=1.717..1.718 rows=1 loops=1)
                          Buffers: shared hit=20
                  ->  Seq Scan on locations loc  (cost=0.77..2.88 rows=1 width=16) (actual time=1.898..2.044 rows=3 loops=1)
                        Filter: ((id <> ALL ($4)) AND (company_id = app.current_company_id()) AND (kind <> 'damaged'::app.location_kind))
                        Rows Removed by Filter: 1
                        Buffers: shared hit=29
  CTE kept
    ->  Result  (cost=2027.39..2430.88 rows=13000 width=166) (actual time=218.829..282.401 rows=13000 loops=1)
          One-Time Filter: (($16 = app.current_company_id()) AND ($12 = app.current_company_id()))
          Buffers: shared hit=40537
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=4.065..4.066 rows=1 loops=1)
                  Buffers: shared hit=33
          InitPlan 11 (returns $10)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=1.731..1.731 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=5.552..5.553 rows=1 loops=1)
                  Buffers: shared hit=33
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.185..0.186 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 14 (returns $13)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.632..0.633 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 15 (returns $14)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.010..3.011 rows=1 loops=1)
                  Buffers: shared hit=16
          InitPlan 16 (returns $15)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=2.262..2.263 rows=1 loops=1)
                  Buffers: shared hit=17
          InitPlan 17 (returns $16)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.180..0.181 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Hash Join  (cost=2025.31..2201.30 rows=13000 width=206) (actual time=206.673..253.353 rows=13000 loops=1)
                Hash Cond: (i.base_unit_id = u.id)
                Buffers: shared hit=40447
                ->  Hash Left Join  (cost=2022.70..2128.41 rows=13000 width=218) (actual time=206.332..241.663 rows=13000 loops=1)
                      Hash Cond: (i.id = ic.item_id)
                      Buffers: shared hit=40438
                      ->  Hash Left Join  (cost=1545.06..1616.64 rows=13000 width=205) (actual time=190.801..213.191 rows=13000 loops=1)
                            Hash Cond: (i.id = q.item_id)
                            Buffers: shared hit=40240
                            ->  Hash Right Join  (cost=1544.41..1567.04 rows=13000 width=141) (actual time=101.612..113.163 rows=13000 loops=1)
                                  Hash Cond: (low.item_id = i.id)
... (111 more plan lines omitted)
```

### `stock.on_hand` — stock.on_hand (in_stock search "vis", limit 40)

- Planning Time: **3.41 ms** | Execution Time: **201.73 ms**

```text
Nested Loop  (cost=1868.80..1868.85 rows=1 width=101) (actual time=201.207..201.259 rows=1 loops=1)
  Buffers: shared hit=8346
  CTE g
    ->  Result  (cost=0.00..0.26 rows=1 width=4) (actual time=1.935..1.937 rows=1 loops=1)
          Buffers: shared hit=19
  CTE lf
    ->  CTE Scan on g g_1  (cost=0.00..0.27 rows=1 width=1) (actual time=0.271..0.275 rows=1 loops=1)
          Buffers: shared hit=2
  CTE products
    ->  Result  (cost=0.80..1577.17 rows=7222 width=74) (actual time=1.079..26.321 rows=1300 loops=1)
          One-Time Filter: ($2 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 3 (returns $2)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.363..0.364 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items i  (cost=0.80..1577.17 rows=7222 width=74) (actual time=0.389..25.148 rows=1300 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Filter: ((strpos(lower(name), 'vis'::text) > 0) OR (strpos(lower(code), 'vis'::text) > 0))
                Rows Removed by Filter: 11700
                Buffers: shared hit=454
  CTE lots
    ->  Result  (cost=0.51..0.51 rows=1 width=52) (actual time=0.789..0.792 rows=0 loops=1)
          One-Time Filter: ($4 = app.current_company_id())
          Buffers: shared hit=4
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.337..0.338 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on batches b  (cost=0.51..0.51 rows=1 width=52) (actual time=0.012..0.012 rows=0 loops=1)
                Filter: (company_id = app.current_company_id())
  CTE places
    ->  Result  (cost=0.77..2.87 rows=1 width=35) (actual time=3.515..3.898 rows=4 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=33
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.174..0.174 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 8 (returns $7)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=2.784..2.785 rows=1 loops=1)
                  Buffers: shared hit=20
          ->  Seq Scan on locations loc  (cost=0.77..2.87 rows=1 width=35) (actual time=3.186..3.563 rows=4 loops=1)
                Filter: ((id <> ALL ($7)) AND (company_id = app.current_company_id()))
                Buffers: shared hit=29
  CTE units
    ->  Result  (cost=0.51..2.56 rows=4 width=20) (actual time=1.508..1.914 rows=4 loops=1)
          One-Time Filter: ($9 = app.current_company_id())
          Buffers: shared hit=13
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.327..0.328 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Seq Scan on units u  (cost=0.51..2.56 rows=4 width=20) (actual time=0.516..0.918 rows=4 loops=1)
                Filter: (company_id = app.current_company_id())
                Buffers: shared hit=9
  CTE base
    ->  Result  (cost=1.44..284.88 rows=1 width=249) (actual time=10.661..180.166 rows=2575 loops=1)
          One-Time Filter: ($11 = app.current_company_id())
          Buffers: shared hit=8325
          InitPlan 12 (returns $11)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.401..0.402 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 13 (returns $12)
            ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=1.768..1.769 rows=1 loops=1)
                  Buffers: shared hit=20
          ->  Nested Loop Left Join  (cost=0.92..284.36 rows=1 width=221) (actual time=9.642..177.175 rows=2575 loops=1)
                Join Filter: (b_1.id = l.batch_id)
                Buffers: shared hit=8319
                ->  Nested Loop  (cost=0.67..284.07 rows=1 width=185) (actual time=8.846..174.787 rows=2575 loops=1)
                      Join Filter: (l.location_id = loc_1.id)
                      Rows Removed by Join Filter: 7725
                      Buffers: shared hit=8315
                      ->  Nested Loop  (cost=0.67..284.04 rows=1 width=149) (actual time=5.322..165.975 rows=2575 loops=1)
                            Buffers: shared hit=8282
                            ->  Nested Loop  (cost=0.67..284.01 rows=1 width=149) (actual time=5.319..163.707 rows=2575 loops=1)
                                  Buffers: shared hit=8282
                                  ->  Hash Join  (cost=0.13..173.09 rows=144 width=112) (actual time=3.022..30.825 rows=1300 loops=1)
                                        Hash Cond: (i_1.base_unit_id = u_1.id)
                                        Buffers: shared hit=471
                                        ->  CTE Scan on products i_1  (cost=0.00..144.44 rows=7222 width=96) (actual time=1.083..27.433 rows=1300 loops=1)
                                              Buffers: shared hit=458
                                        ->  Hash  (cost=0.08..0.08 rows=4 width=48) (actual time=1.927..1.929 rows=4 loops=1)
                                              Buckets: 1024  Batches: 1  Memory Usage: 9kB
... (51 more plan lines omitted)
```

### `orders.aggregate` — orders.aggregate (12-month Accueil SalesPanel unbilled HT)

- Planning Time: **10.20 ms** | Execution Time: **450.28 ms**

```text
Result  (cost=5473.32..5473.58 rows=1 width=69) (actual time=448.819..448.918 rows=1 loops=1)
  Buffers: shared hit=19611
  CTE customers
    ->  Result  (cost=0.77..16.90 rows=25 width=32) (actual time=4.501..10.058 rows=50 loops=1)
          One-Time Filter: ($0 = app.current_company_id())
          Buffers: shared hit=123
          InitPlan 1 (returns $0)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.443..0.445 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 2 (returns $1)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=2.933..2.934 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Seq Scan on customers  (cost=0.77..16.90 rows=25 width=32) (actual time=3.254..8.780 rows=50 loops=1)
                Filter: ($1 AND (company_id = app.current_company_id()))
                Buffers: shared hit=119
  CTE orders
    ->  Result  (cost=2.12..551.52 rows=281 width=112) (actual time=21.812..120.525 rows=3088 loops=1)
          One-Time Filter: ($3 = app.current_company_id())
          Buffers: shared hit=553
          InitPlan 4 (returns $3)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.467..0.468 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 5 (returns $4)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=8.801..8.803 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Hash Join  (cost=1.59..551.00 rows=281 width=112) (actual time=20.853..118.558 rows=3088 loops=1)
                Hash Cond: (o.customer_id = c.id)
                Join Filter: app._order_list_match((o.status)::text, o.created_by, o.year, o.number, c.name, NULL::boolean, '{}'::text[], NULL::text, NULL::text, true)
                Buffers: shared hit=549
                ->  Index Scan using sales_orders_salesperson_idx on sales_orders o  (cost=0.53..320.22 rows=1685 width=104) (actual time=10.443..18.097 rows=3088 loops=1)
                      Index Cond: (company_id = app.current_company_id())
                      Filter: ($4 AND (order_date >= '2025-12-01'::date) AND (order_date <= '2026-11-30'::date))
                      Rows Removed by Filter: 6
                      Buffers: shared hit=426
                ->  Hash  (cost=0.50..0.50 rows=25 width=48) (actual time=10.161..10.163 rows=50 loops=1)
                      Buckets: 1024  Batches: 1  Memory Usage: 12kB
                      Buffers: shared hit=123
                      ->  CTE Scan on customers c  (cost=0.00..0.50 rows=25 width=48) (actual time=4.505..10.117 rows=50 loops=1)
                            Buffers: shared hit=123
  CTE policies
    ->  Result  (cost=0.80..1382.17 rows=13000 width=22) (actual time=3.895..16.143 rows=13000 loops=1)
          One-Time Filter: ($6 = app.current_company_id())
          Buffers: shared hit=458
          InitPlan 7 (returns $6)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=2.638..2.639 rows=1 loops=1)
                  Buffers: shared hit=2
          ->  Index Scan using items_company_auto_number_idx on items  (cost=0.80..1382.17 rows=13000 width=22) (actual time=0.748..7.273 rows=13000 loops=1)
                Index Cond: (company_id = app.current_company_id())
                Buffers: shared hit=454
  CTE picked
    ->  Result  (cost=767.78..1086.52 rows=799 width=92) (actual time=137.129..179.749 rows=6176 loops=1)
          One-Time Filter: ($8 = app.current_company_id())
          Buffers: shared hit=7076
          InitPlan 9 (returns $8)
            ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.758..0.759 rows=1 loops=1)
                  Buffers: shared hit=2
          InitPlan 10 (returns $9)
            ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=3.029..3.031 rows=1 loops=1)
                  Buffers: shared hit=16
          ->  Hash Right Join  (cost=767.26..1084.00 rows=799 width=102) (actual time=135.881..176.545 rows=6176 loops=1)
                Hash Cond: (it.id = l.item_id)
                Buffers: shared hit=7072
                ->  CTE Scan on policies it  (cost=0.00..260.00 rows=13000 width=48) (actual time=3.899..24.992 rows=13000 loops=1)
                      Buffers: shared hit=458
                ->  Hash  (cost=763.50..763.50 rows=281 width=70) (actual time=131.782..131.786 rows=6176 loops=1)
                      Buckets: 8192 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 692kB
                      Buffers: shared hit=6614
                      ->  Hash Join  (cost=753.66..763.50 rows=281 width=70) (actual time=18.613..126.239 rows=6176 loops=1)
                            Hash Cond: (o_1.id = l.sales_order_id)
                            Buffers: shared hit=6614
                            ->  CTE Scan on orders o_1  (cost=0.00..5.62 rows=281 width=20) (actual time=0.002..101.509 rows=3088 loops=1)
                                  Buffers: shared hit=405
                            ->  Hash  (cost=713.92..713.92 rows=3179 width=66) (actual time=18.598..18.599 rows=6188 loops=1)
                                  Buckets: 8192 (originally 4096)  Batches: 1 (originally 1)  Memory Usage: 657kB
                                  Buffers: shared hit=6209
                                  ->  Index Scan using sales_order_lines_company_id_id_key on sales_order_lines l  (cost=0.53..713.92 rows=3179 width=66) (actual time=3.562..16.287 rows=6188 loops=1)
                                        Index Cond: (company_id = app.current_company_id())
                                        Filter: $9
                                        Buffers: shared hit=6209
  CTE documents
... (220 more plan lines omitted)
```

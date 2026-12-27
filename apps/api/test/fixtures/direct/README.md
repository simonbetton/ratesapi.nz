# Direct source fixtures

Captured from institution websites and their public rate feeds on 4–5 October 2026. `responses.json` maps each requested HTTPS URL to the source content consumed by its adapter. These values are test snapshots, not a statement of today's rates.

Captures are reduced to relevant tables, paragraphs, rate feed entries, or structured page components. Styles, images, tracking scripts, transient bootstrap attributes and unrelated components are removed. Some structural navigation and surrounding prose remain where needed to preserve real selector and text boundaries. Reduction was checked against every parser: outputs and discovered document URLs are unchanged. ANZ's embedded page model retains the rate references and card-fee components; Kiwibank retains the rate placeholders and corresponding feed objects. Source text and values used in assertions are preserved. Fixtures contain no rates copied from comparison sites.

Tests check both successful extraction and rejection of missing, disabled, ambiguous, malformed or incomplete inputs. Review source meaning before changing fixtures: a deposit rate, default interest rate, comparison rate, illustrative calculator value, or expired promotion is not interchangeable with the product's advertised lending rate.

Production collectors never import this directory and never fall back to these fixtures.

The Paraloan capture was refreshed on 14 December 2026 from the [costs of borrowing disclosure](https://www.paraloan.org.nz/costs-of-borrowing.htm). It keeps the overall range and default interest alongside the three product rates so tests can check that a missing product fails extraction.

The Resimac entry was refreshed from its rendered rates page on 27 December 2026, after its table header rows changed. It keeps the main content, including all five rate tables, the 24-month offers and both disclaimers.

The Heartland car-loan entry was refreshed from its public rates, fees and terms page on 14 November 2026. It retains the standard loan and Tesla disclosure sections, including default-interest text. Tesla now publishes separate principal-and-interest and guaranteed-future-value rates; the capture preserves the source's "Guranteed" spelling. Tests require both repayment plans and reject missing, duplicate, invalid or misplaced rates.

The Avanti Finance and Welcome entries were refreshed from their public pages on 21 October 2026 after scheduled collection failed. Avanti retains the contract-specific base-variable-rate sentences, surrounding fixed-rate ranges, loan rates and default-interest text. Welcome retains the residential rate cards and lending guidelines after removal of its commercial fixed-rate card. Tests verify exact rates, reject incomplete or ambiguous disclosures, and keep commercial and default-interest rates out of residential results.

ASB and Westpac captures were taken from rendered Chromium DOM on 5 October. Public bootstrap API-key attributes, scripts and page-model attributes are stripped. Tests retain populated cells, product labels and eligibility text; runtime collection requires successful feed responses before accepting these pages.

The BNZ mortgage fixture was refreshed from the initial first-party comparison page HTML on 8 December 2026. It retains the rate table, footnote anchors and Better Future offer, without embedded scripts or rate-model attributes.

TSB captures were taken through Browser Use Cloud on 5 October. Fixtures retain the formal mortgage, personal-loan, overdraft and Credit Mastercard tables. Default-interest rows and additional-card fees remain in the inputs to verify that they are not mistaken for ordinary lending rates or primary annual fees. Personal-loan closure text is preserved. The debit-card exclusion was checked against TSB’s own debit-card page.

Expanded captures include current linked disclosure text for Basecorp, Liberty, CFML, Xceda and Gold Band. `liberty-disclosure.pdf` is a small real PDF used to verify byte-level extraction and rejection of non-PDF responses. Bank of India fixtures retain its currently published schedule date; Christian Savings retains both minimum-deposit percentages and loan rates to guard against confusing them.

`wbs-home-loans.html` was captured from https://wbs.net.nz/home-loans/ on 8 October 2026. It preserves the five published mortgage rows, including the newly added 36-month term that invalidated the former exact four-row assumption.

`sbs-rendered-rates.html` was captured from https://www.sbsbank.co.nz/rates in Chromium on 22 October 2026. It retains the original tables and generated Stacktable mobile layouts, including default-interest and deposit rows. Tests extract the original lending tables and reject missing, duplicate or malformed originals even when their mobile layouts remain.

`westpac-koru-cards.html` was captured from Westpac's rendered cards terms, fees and rates page on 3 November 2026 after Airpoints cards were renamed to Koru. It retains the main content, populated purchase/cash-advance tables and product fee anchors. Scripts and nonessential attributes are removed. Regression tests cover all seven cards, the renamed fee anchors, and rejection of missing or duplicated product rows. The older Airpoints capture remains covered.

The December 5 NBS capture retains the three lender tables, including their individual disclosure dates. Its main home-loan table was refreshed on 15 December 2026, when NBS marked the variable and Flexi Loan labels with a footnote for new-client rates. The Westpac mortgage fixture reproduces the two rendered rate tables checked in Chromium that day after Westpac removed separate fixed tiers. It retains the rate-cell class and section IDs used by the readiness check; Greater Choices still uses its separate disclosure fixture.

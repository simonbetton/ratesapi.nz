import { load } from "cheerio";

import {
  matchingTable,
  page,
  percentage,
  plainText,
  requireCount,
  requiredMatch,
  tableRows,
  termMonths,
} from "./parsing";
import type { DirectSource, Observation } from "./types";

const baroda =
  "https://www.barodanzltd.co.nz/rates-and-charges/rate-of-interest-on-loans";
const ccb = "https://nz.ccb.com/lng/newzealand/en/service/262586.shtml";
const icbc =
  "https://nz.icbc.com.cn/ICBC/%E6%B5%B7%E5%A4%96%E5%88%86%E8%A1%8C/%E5%B7%A5%E9%93%B6%E6%96%B0%E8%A5%BF%E5%85%B0%E7%BD%91%E7%AB%99/EN/RatesFees/HomeLoans/HomeLoan.htm";
const resimac = "https://www.resimac.co.nz/home-loans/rates-all";

const resimacTerms = [null, 12, 24, 36, 48, 60];

/** Read terms from the table's header row, so a moved or added column cannot shift a rate. */
function resimacFixedRows([header = [], ...rows]: string[][]) {
  const terms = header
    .slice(1)
    .map((label) => termMonths(label.replace(/\byr\b/u, "year")));
  if (
    new Set(terms).size !== terms.length ||
    resimacTerms.some((term) => !terms.includes(term)) ||
    rows.some((row) => row.length !== header.length)
  ) {
    throw new Error(`Resimac fixed term columns changed: ${header.join("|")}`);
  }
  return rows.map(([tier = "", ...cells]) => ({
    tier,
    rates: terms.map((termInMonths, index) => ({
      termInMonths,
      rate: percentage(cells[index] ?? ""),
    })),
  }));
}

export const otherMortgageSources: DirectSource[] = [
  {
    id: "baroda-mortgage",
    institution: "bank-of-baroda",
    dataset: "mortgage-rates",
    urls: [baroda],
    browser: { [baroda]: { selector: "table td", minimumRates: 1 } },
    parse(pages) {
      const text = plainText(page(pages, baroda));
      const section =
        requiredMatch(
          text,
          /Home Loan Standard rate (?<section>.+?) Loan for professionals/gu
        )[1] ?? "";
      const floating = requiredMatch(
        section,
        /subject to change:\s*(?<rate>[\d.]+)% p\.a\. Floating/gu
      );
      const matches = requireCount(
        [
          ...section.matchAll(
            /(?<rate>[\d.]+)%\s*p\.a\. Fixed for (?<term>6 Months|one year|18 Months|two year|three year)/gu
          ),
        ],
        5
      );
      return [
        {
          product: "Standard",
          rate: percentage(floating[1] ?? ""),
          termInMonths: null,
          sourceUrl: baroda,
        },
        ...matches.map((m) => ({
          product: "Standard",
          rate: percentage(m[1] ?? ""),
          termInMonths: termMonths(
            (m[2] ?? "")
              .replace("one", "1")
              .replace("two", "2")
              .replace("three", "3")
          ),
          sourceUrl: baroda,
        })),
      ];
    },
  },
  {
    id: "ccb-mortgage",
    institution: "china-construction-bank",
    dataset: "mortgage-rates",
    urls: [ccb],
    browser: { [ccb]: { selector: "table td", minimumRates: 16 } },
    parse(pages) {
      const rows = matchingTable(
        page(pages, ccb),
        /^Term Special Rate\* Standard Rate/u
      );
      const data = requireCount(
        rows.slice(1).filter((r) => r.length === 3),
        8
      );
      return data.flatMap(([term, special, standard]) => [
        {
          product: "Special",
          rate: percentage(special ?? ""),
          termInMonths: termMonths(term ?? ""),
          sourceUrl: ccb,
          condition:
            "Minimum 20% equity and NZ local income; lender criteria and fees apply.",
        },
        {
          product: "Standard",
          rate: percentage(standard ?? ""),
          termInMonths: termMonths(term ?? ""),
          sourceUrl: ccb,
        },
      ]);
    },
  },
  {
    id: "icbc-mortgage",
    institution: "icbc",
    dataset: "mortgage-rates",
    urls: [icbc],
    browser: {
      [icbc]: { selector: "table.ke-zeroborder td", minimumRates: 8 },
    },
    parse(pages) {
      const $ = load(page(pages, icbc));
      const rows = tableRows($, "table.ke-zeroborder");
      const header = rows.findIndex(
        (r) => r[0] === "Term" && r[1] === "Standard Rate"
      );
      if (header === -1) {
        throw new Error("ICBC standard rate header changed");
      }
      return requireCount(rows.slice(header + 1), 8).map(([term, value]) => ({
        product: "Standard",
        rate: percentage(value ?? ""),
        termInMonths: termMonths(term ?? ""),
        sourceUrl: icbc,
        condition:
          "Standard rate; additional risk premiums may apply following credit assessment.",
      }));
    },
  },
  {
    id: "resimac-mortgage",
    institution: "resimac",
    dataset: "mortgage-rates",
    urls: [resimac],
    browser: {
      [resimac]: {
        selector: ".resimac-library--table_row_item",
        minimumRates: 66,
      },
    },
    parse(pages) {
      const $ = load(page(pages, resimac));
      const tables = requireCount(
        $(".resimac-library--table_layout").toArray(),
        5
      );
      const headings = tables.map((table) =>
        $(table)
          .closest(".resimac-library--g_content_slot")
          .find("h2")
          .text()
          .trim()
      );
      const expectedHeadings = [
        "Standard Prime Full Doc Rates.",
        "Standard Prime Alt Doc Rates.",
        "Specialist Full Doc and Specialist Alt Doc Rates.",
        "Specialist Full Doc and Specialist Alt Doc Rates.",
        "Specialist Investment Rates.",
      ];
      if (headings.join("|") !== expectedHeadings.join("|")) {
        throw new Error("Resimac table order or headings changed");
      }
      const grids = tables.map((table) =>
        $(table)
          // Header rows dropped the library prefix in December 2026.
          .find(".resimac-library--table_row_layout, .table_row_layout")
          .toArray()
          .map((row) =>
            $(row)
              .children()
              .toArray()
              .map((cell) => $(cell).text().replaceAll(/\s+/gu, " ").trim())
          )
      );
      const specialistRows = [...(grids[2] ?? []), ...(grids[3] ?? [])];
      const specialistHeaders = specialistRows
        .filter((row) => row[0]?.startsWith("Specialist"))
        .map((row) => row.join("|"))
        .join(";");
      if (
        specialistHeaders !==
        "Specialist Full Doc|Clear|Plus|Assist;Specialist Alt Doc|Clear|Plus|Assist"
      ) {
        throw new Error(
          `Resimac specialist columns changed: ${specialistHeaders}`
        );
      }
      const regular = [grids[0], grids[1], grids[4]].flatMap((rows) =>
        resimacFixedRows(rows ?? [])
      );
      const tiers = regular.map((row) => row.tier).join("|");
      if (tiers !== "≤ 80% LVR|80.01-90% LVR (OO only)|≤ 80% LVR|≤ 65% LVR*") {
        throw new Error(`Resimac LVR rows changed: ${tiers}`);
      }
      const labels = [
        "Prime Full Doc ≤80% LVR",
        "Prime Full Doc 80.01–90% LVR",
        "Prime Alt Doc ≤80% LVR",
        "Specialist Investment ≤65% LVR",
      ];
      const rates: Observation[] = regular.flatMap((row, index) =>
        row.rates.map(({ termInMonths, rate }) => ({
          product: labels[index] ?? "",
          rate,
          termInMonths,
          sourceUrl: resimac,
          condition: [
            "Owner occupied or investment; new eligible loans, subject to credit assessment and fees.",
            "Owner occupied only; subject to credit assessment and fees.",
            "Owner occupied or investment; new eligible loans, subject to credit assessment and fees.",
            "Non-CCCFA investment lending; up to 70% LVR for eligible properties, establishment fee applies.",
          ][index],
        }))
      );
      const specialist = requireCount(
        specialistRows.filter(
          (r) => r.length === 4 && /% p\.a\./u.test(r[1] ?? "")
        ),
        14
      );
      for (const [index, row] of specialist.entries()) {
        for (const [col, tier] of ["Clear", "Plus", "Assist"].entries()) {
          rates.push({
            product: `Specialist ${index < 7 ? "Full" : "Alt"} Doc ${tier} ${row[0]}`,
            rate: percentage(row[col + 1] ?? ""),
            termInMonths: null,
            sourceUrl: resimac,
            condition:
              "New eligible loans; borrower category, security, LVR and credit assessment apply.",
          });
        }
      }
      const text = plainText(page(pages, resimac));
      for (const doc of ["Full", "Alt"]) {
        rates.push({
          product: `Specialist Clear ${doc} Doc ≤80% LVR`,
          rate: percentage(
            requiredMatch(
              text,
              / Doc 24 month fixed rate of (?<rate>[\d.]+)%/gu,
              `Specialist Clear ${doc}`
            )[1] ?? ""
          ),
          termInMonths: 24,
          sourceUrl: resimac,
          condition:
            "Specialist Clear loans up to 80% LVR; subject to credit assessment and fees.",
        });
      }
      return rates;
    },
  },
];

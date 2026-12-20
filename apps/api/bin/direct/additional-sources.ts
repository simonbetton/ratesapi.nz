import { load } from "cheerio";

import type { DataType } from "../../src/lib/data-loader";
import { isValidIsoDate } from "../../src/models/api";
import {
  matchingTable,
  page,
  percentage,
  plainText,
  requireCount,
  requiredMatch,
  termMonths,
} from "./parsing";
import type { DirectSource, Observation } from "./types";

const financeNow = "https://www.financenow.co.nz/personal-loans/";
const financeNowCard = "https://www.financenow.co.nz/credit-cards/now-rewards/";
const paraloan = "https://www.paraloan.org.nz/costs-of-borrowing.htm";
const westpacLoan = "https://www.westpac.co.nz/personal-loans/";
const westpacEv = "https://www.westpac.co.nz/personal-loans/ev-loan/";
const wbs = "https://wbs.net.nz/home-loans/";
const hbs = "https://www.heretaungabuildingsociety.co.nz/borrow/";
const fmt = "https://fmt.co.nz/lending-criteria-and-rates/";
const general = "https://generalfinance.co.nz/loans/";
const welcome = "https://www.welcome.co.nz/borrow/";
const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const aucklandDate = new Intl.DateTimeFormat("en-NZ", {
  timeZone: "Pacific/Auckland",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function checkFinanceNowExpiry(expiry: string, observedAt: Date) {
  const [day = "", monthName = "", year] = expiry.split(" ");
  const monthIndex = monthNames.findIndex(
    (name) => name.toLowerCase() === monthName.toLowerCase()
  );
  const month = String(monthIndex + 1).padStart(2, "0");
  const lastDay = `${year}-${month}-${day.padStart(2, "0")}`;
  if (!isValidIsoDate(lastDay)) {
    throw new Error(
      "Invalid Finance Now promotion expiry; review current disclosure"
    );
  }
  const observed = Object.fromEntries(
    aucklandDate
      .formatToParts(observedAt)
      .map(({ type, value }) => [type, value])
  );
  if (`${observed.year}-${observed.month}-${observed.day}` > lastDay) {
    throw new Error(
      "Finance Now promotion has expired; review current disclosure"
    );
  }
}

function single(
  institution: string,
  dataset: DataType,
  url: string,
  product: string,
  pattern: RegExp,
  details: Partial<Observation> = {}
): DirectSource {
  return {
    id: `${institution}-${dataset}`,
    institution,
    dataset,
    urls: [url],
    parse(pages) {
      const match = requiredMatch(plainText(page(pages, url)), pattern);
      const rate = percentage(match[1] ?? "");
      return [
        {
          product,
          sourceUrl: url,
          rate,
          ...details,
          ...(match[2]
            ? { rateMaximum: percentage(match[2]), rateType: "range" as const }
            : {}),
        },
      ];
    },
  };
}

function financeNowSource(
  dataset: "personal-loan-rates" | "car-loan-rates"
): DirectSource {
  return {
    id: `finance-now-${dataset}`,
    institution: "finance-now",
    dataset,
    urls: [financeNow],
    // Plain requests from GitHub can receive 403 even when local HTTP works.
    browser: {
      [financeNow]: {
        selector: "body",
        minimumRates: 1,
        rateTextPattern:
          /Interest\s+rates\s+for\s+personal\s+loans\s+range\s+from/u,
        cloudChallenge: true,
      },
    },
    parse(pages, observedAt = new Date()) {
      const text = plainText(page(pages, financeNow));
      const match = requiredMatch(
        text,
        /Interest rates for personal loans range from (?<rate>[\d.]+)% to (?<maximum>[\d.]+)% p\.a\. until (?<expiry>\d{1,2} [A-Za-z]+ \d{4})/gu
      );
      const expiry = match[3] ?? "";
      checkFinanceNowExpiry(expiry, observedAt);
      return [
        {
          product: "Personal Loan",
          sourceUrl: financeNow,
          rate: percentage(match[1] ?? ""),
          rateMaximum: percentage(match[2] ?? ""),
          rateType: "range",
          condition: `Promotional fixed rates for applications through ${expiry}; subject to credit assessment. Secured or unsecured personal loan${dataset === "car-loan-rates" ? " for vehicle purchase" : ""}.`,
        },
      ];
    },
  };
}

const aotea = "https://aoteafinance.co.nz/costs-of-borrowing/";

export const additionalSources: DirectSource[] = [
  {
    ...single(
      "aotea-finance",
      "personal-loan-rates",
      aotea,
      "Personal Loan",
      /Annual Interest Rate is fixed for the whole contract being from (?<rate>[\d.]+)% to (?<maximum>[\d.]+)%/gu,
      {
        condition:
          "Fixed rate depends on individual credit assessment; default interest excluded.",
      }
    ),
    // GitHub can receive an HTTP 200 shell with no readable rate disclosure.
    browser: {
      [aotea]: {
        selector: "body",
        minimumRates: 1,
        rateTextPattern: /Annual\s+Interest\s+Rate\s+is\s+fixed/u,
        cloudChallenge: true,
      },
    },
  },
  financeNowSource("personal-loan-rates"),
  financeNowSource("car-loan-rates"),
  {
    id: "finance-now-cards",
    institution: "finance-now",
    dataset: "credit-card-rates",
    urls: [financeNowCard],
    browser: { [financeNowCard]: { selector: "body", minimumRates: 1 } },
    parse(pages) {
      const text = plainText(page(pages, financeNowCard));
      return [
        {
          product: "NOW Rewards Visa",
          sourceUrl: financeNowCard,
          rate: percentage(
            requiredMatch(
              text,
              /(?<rate>[\d.]+)\s*% p\.a\.Purchase interest rate/gu
            )[1] ?? ""
          ),
          cashAdvanceRate: percentage(
            requiredMatch(
              text,
              /(?<rate>[\d.]+)\s*% p\.a\.Cash advance interest rate/gu
            )[1] ?? ""
          ),
          primaryFeeNZD:
            Number(
              requiredMatch(text, /\$(?<fee>[\d.]+)6-monthly account fee/gu)[1]
            ) * 2,
        },
      ];
    },
  },
  single(
    "paraloan",
    "mortgage-rates",
    paraloan,
    "For people with physical disabilities....from",
    /Home loans are between (?<rate>[\d.]+)% and (?<maximum>[\d.]+)%/gu,
    {
      termInMonths: null,
      term: "By agreement",
      condition:
        "Applicants with physical disabilities; security and access to other funding affect the rate. First or second mortgage.",
    }
  ),
  single(
    "paraloan",
    "personal-loan-rates",
    paraloan,
    "For people with physical disabilities",
    /Unsecured loans are (?<rate>[\d.]+)%/gu,
    {
      plan: "Unsecured",
      condition:
        "Applicants with physical disabilities; subject to Paraloan eligibility and lending approval.",
    }
  ),
  single(
    "paraloan",
    "car-loan-rates",
    paraloan,
    "For people with physical disabilities",
    /Car loans are between (?<rate>[\d.]+)% and (?<maximum>[\d.]+)%/gu,
    {
      plan: "Secured",
      condition:
        "Applicants with physical disabilities; property security preferred, vehicle security considered with guarantee.",
    }
  ),
  ...(["personal-loan-rates", "car-loan-rates"] as const).map(
    (dataset): DirectSource => ({
      id: `westpac-${dataset}`,
      institution: "westpac",
      dataset,
      urls: [westpacLoan, westpacEv],
      browser: {
        [westpacLoan]: { selector: "p", minimumRates: 1 },
        [westpacEv]: { selector: "p", minimumRates: 1 },
      },
      parse(pages) {
        const standard = requiredMatch(
          plainText(page(pages, westpacLoan)),
          /Westpac standard personal loan interest rate of (?<rate>[\d.]+)% p\.a\./gu
        );
        const ev = requiredMatch(
          plainText(page(pages, westpacEv)),
          /Our EV personal loan allows you to borrow at a low interest rate of (?<rate>[\d.]+)%/gu
        );
        return [
          {
            product: "Personal Loan",
            rate: percentage(standard[1] ?? ""),
            sourceUrl: westpacLoan,
            plan: "Unsecured",
            condition:
              "Variable personal loan rate; standard lending criteria apply.",
          },
          {
            product: "EVs and e-Bikes",
            rate: percentage(ev[1] ?? ""),
            sourceUrl: westpacEv,
            plan: "Unsecured",
            condition:
              "Variable rate for eligible electric/hybrid cars, e-mopeds and e-bikes; Westpac transaction account required.",
          },
        ];
      },
    })
  ),
  {
    id: "wbs-mortgage",
    institution: "wairarapa-bldg-society",
    dataset: "mortgage-rates",
    urls: [wbs],
    // The public page can deny plain HTTP from GitHub-hosted runners.
    browser: {
      [wbs]: {
        selector: "table.twoColumns td.body",
        minimumRates: 4,
        cloudChallenge: true,
      },
    },
    parse(pages) {
      const rows = matchingTable(page(pages, wbs), /^Term Rate/u).slice(1);
      const terms = new Set<number | null>();
      const rates = rows.map((row) => {
        const [term, rate] = requireCount(row, 2);
        const termInMonths = termMonths((term ?? "").replace(/^Fixed /u, ""));
        if (terms.has(termInMonths)) {
          throw new Error(`Duplicate WBS mortgage term: ${term}`);
        }
        terms.add(termInMonths);
        return {
          product: "Residential Standard",
          rate: percentage(rate ?? ""),
          termInMonths,
          sourceUrl: wbs,
          condition:
            "Standard residential rate; margins of 0.50% to 2.00% can apply in some circumstances.",
        };
      });
      // Preserve the reviewed baseline while allowing additional supported terms.
      if ([null, 12, 18, 24].some((term) => !terms.has(term))) {
        throw new Error("WBS is missing a reviewed mortgage term");
      }
      return rates;
    },
  },
  {
    id: "hbs-mortgage",
    institution: "heretaunga-bldg-socy",
    dataset: "mortgage-rates",
    urls: [hbs],
    parse(pages) {
      const text = plainText(page(pages, hbs));
      const match = requiredMatch(
        text,
        /Mortgage rates Floating (?<floating>[\d.]+)% Fixed 1 year\s*(?<one>[\d.]+)% Fixed 2 years\s*(?<two>[\d.]+)%/gu
      );
      return [null, 12, 24].map((termInMonths, index) => ({
        product: "Residential",
        rate: percentage(match[index + 1] ?? ""),
        termInMonths,
        sourceUrl: hbs,
      }));
    },
  },
  {
    id: "fmt-mortgage",
    institution: "first-mortgage-trust",
    dataset: "mortgage-rates",
    urls: [fmt],
    parse(pages) {
      const text = plainText(page(pages, fmt));
      return ["Standard", "Development"].map((name) => {
        const match = requiredMatch(
          text,
          / Loans\s*:\s*from (?<rate>[\d.]+)% on lending up to \$(?<limit>\d+(?:\.\d+)?)m/gu,
          name
        );
        const limit = match[2] ?? "";
        return {
          product: `${name} - from`,
          rate: percentage(match[1] ?? ""),
          rateType: "from",
          termInMonths: null,
          term: "By agreement",
          condition: `Loans up to $${limit} million; actual rate depends on credit assessment and security. Larger loans are priced individually.`,
          sourceUrl: fmt,
        };
      });
    },
  },
  single(
    "general-finance",
    "mortgage-rates",
    general,
    "Short term bridging 1st mortgages ....from",
    /RatesInterest Rate\(where a first mortgage residential security is taken\) from (?<rate>[\d.]+)%/gu,
    {
      rateType: "from",
      termInMonths: null,
      term: "By agreement",
      condition:
        "First mortgage over residential property; non-CCCFA lending. Loan terms up to three years.",
    }
  ),
  {
    id: "welcome-mortgage",
    institution: "welcome",
    dataset: "mortgage-rates",
    urls: [welcome],
    browser: {
      [welcome]: {
        selector: ".rate-overview__card_content li",
        minimumRates: 4,
      },
    },
    parse(pages) {
      const html = page(pages, welcome);
      const text = plainText(html);
      const $ = load(html);
      // The residential card remains valid when commercial products disappear.
      const [fixed] = requireCount(
        $(".rate-overview__card_content")
          .toArray()
          .filter(
            (card) =>
              $(card).find("h3").text().trim() === "Residential Fixed Rates."
          ),
        1
      );
      const matches = $(fixed)
        .find("li")
        .toArray()
        .map((row) =>
          requiredMatch(
            plainText($.html(row)),
            /^(?<term>\d+ (?:months|years)) - from (?<rate>[\d.]+)%$/gu
          )
        );
      if (matches.length < 4) {
        throw new Error(
          `Expected at least 4 Welcome residential fixed rates, found ${matches.length}`
        );
      }
      const terms = new Set(matches.map((match) => termMonths(match[1] ?? "")));
      if (terms.size !== matches.length) {
        throw new Error("Welcome has duplicate residential mortgage terms");
      }
      if ([6, 12, 24].some((term) => !terms.has(term))) {
        throw new Error(
          "Welcome is missing a reviewed residential mortgage term"
        );
      }
      const rates: Observation[] = matches.map((match) => ({
        product: "Short-term first mortgages from:",
        rate: percentage(match[2] ?? ""),
        rateType: "from",
        termInMonths: termMonths(match[1] ?? ""),
        sourceUrl: welcome,
        condition:
          "Residential property; up to 70% LVR plus fees. Non-CCCFA lending through mortgage advisers; subject to credit assessment.",
      }));
      rates.push({
        product: "Short-term first mortgages from:",
        sourceUrl: welcome,
        rateType: "from",
        condition:
          "Residential property; up to 70% LVR plus fees. Non-CCCFA lending through mortgage advisers; subject to credit assessment.",
        rate: percentage(
          requiredMatch(
            text,
            /Residential Variable Rate \(3-12 months\) - from (?<rate>[\d.]+)%/gu
          )[1] ?? ""
        ),
        termInMonths: null,
      });
      return rates;
    },
  },
];

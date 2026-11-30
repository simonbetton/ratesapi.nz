import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { toSavableJson } from "../src/lib/data-loader";
import type { DataType, SupportedModels } from "../src/lib/data-loader";
import { generateId } from "../src/lib/generate-id";
import type { CarLoanRates } from "../src/models/car-loan-rates";
import type { CreditCardRates } from "../src/models/credit-card-rates";
import type { MortgageRates } from "../src/models/mortgage-rates";
import type { PersonalLoanRates } from "../src/models/personal-loan-rates";

const seedDate = "2026-04-30";
const wranglerConfigPath = fileURLToPath(
  new URL("../wrangler.toml", import.meta.url)
);

const mortgageRates: MortgageRates = {
  type: "MortgageRates",
  lastUpdated: "2026-04-30T00:00:00.000Z",
  data: [
    {
      id: "institution:anz",
      name: "ANZ",
      products: [
        {
          id: "product:anz:standard",
          name: "Standard",
          rates: [
            {
              id: "rate:anz:standard:6-months",
              rate: 6.29,
              term: "6 months",
              termInMonths: 6,
            },
            {
              id: "rate:anz:standard:1-year",
              rate: 6.49,
              term: "1 year",
              termInMonths: 12,
            },
          ],
        },
      ],
    },
  ],
};

const personalLoanRates: PersonalLoanRates = {
  type: "PersonalLoanRates",
  lastUpdated: "2026-04-30T00:00:00.000Z",
  data: [
    {
      id: "institution:asb",
      name: "ASB",
      products: [
        {
          id: "product:asb:personal-loan",
          name: "Personal Loan",
          rates: [
            {
              id: "rate:asb:personal-loan:secured",
              rate: 12.95,
              plan: "Secured",
              condition: "$3,000 to $50,000",
            },
          ],
        },
      ],
    },
  ],
};

function asbCarLoanSample(product: "Car Loan" | "Personal Loan"): CarLoanRates {
  return {
    type: "CarLoanRates",
    lastUpdated: "2026-04-30T00:00:00.000Z",
    data: [
      {
        id: "institution:asb",
        name: "ASB",
        products: [
          {
            id: generateId(["product", "asb", product]),
            name: product,
            rates: [
              {
                id: generateId(["rate", "asb", product, "secured"]),
                rate: 13.95,
                plan: "Secured",
                condition: "$5,000 plus",
              },
            ],
          },
        ],
      },
    ],
  };
}

const carLoanRates = asbCarLoanSample("Personal Loan");

const creditCardRates: CreditCardRates = {
  type: "CreditCardRates",
  lastUpdated: "2026-04-30T00:00:00.000Z",
  data: [
    {
      id: "issuer:amex",
      name: "Amex",
      plans: [
        {
          id: "plan:amex:airpoints-card",
          name: "Airpoints Card",
          interestFreePeriodInMonths: 55,
          primaryFeeNZD: 195,
          balanceTransferRate: null,
          balanceTransferPeriod: null,
          cashAdvanceRate: 22.95,
          purchaseRate: 21.95,
        },
      ],
    },
  ],
};

const seedRows: { dataType: DataType; data: SupportedModels }[] = [
  { dataType: "mortgage-rates", data: mortgageRates },
  { dataType: "personal-loan-rates", data: personalLoanRates },
  { dataType: "car-loan-rates", data: carLoanRates },
  { dataType: "credit-card-rates", data: creditCardRates },
];

export function localSeedSql(): string {
  const seedStatements: string[] = [];

  for (const row of seedRows) {
    const data = toSavableJson(row.data);

    seedStatements.push(
      `INSERT OR IGNORE INTO latest_data (data_type, data, last_updated) VALUES ('${row.dataType}', '${data}', '${row.data.lastUpdated}')`,
      `INSERT OR IGNORE INTO historical_data (data_type, date, data) VALUES ('${row.dataType}', '${seedDate}', '${data}')`
    );
  }

  // Replace only the untouched sample from earlier local setups. A collection
  // may already own the row, even if its stored payload happens to match.
  const legacyData = toSavableJson(asbCarLoanSample("Car Loan"));
  seedStatements.push(
    `UPDATE latest_data SET data = '${toSavableJson(carLoanRates)}'
     WHERE data_type = 'car-loan-rates' AND data = '${legacyData}'
       AND last_updated = '${carLoanRates.lastUpdated}' AND last_checked IS NULL
       AND NOT EXISTS (SELECT 1 FROM publication_state WHERE data_type = 'car-loan-rates')`
  );
  return seedStatements.join(";");
}

if (import.meta.main) {
  runLocalD1(localSeedSql());
}

function runLocalD1(command: string): void {
  execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      "ratesapi-data",
      "--config",
      wranglerConfigPath,
      "--env",
      "development",
      "--local",
      "--command",
      command,
    ],
    {
      stdio: "inherit",
    }
  );
}

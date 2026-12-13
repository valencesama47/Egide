import { randomUUID } from "node:crypto";

export interface Account {
  readonly id: string;
  readonly owner: string;
  readonly label: string;
  /** In cents, so that sums stay exact. */
  readonly balance: number;
}

export interface Transfer {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly amount: number;
  readonly at: string;
}

export interface Page {
  readonly offset: number;
  readonly limit: number;
}

/** In memory: everything is lost when the process stops. */
export class Bank {
  readonly #accounts = new Map<string, Account>();
  readonly #transfers: Transfer[] = [];

  open(owner: string, label: string, balance: number): Account {
    const account = { id: randomUUID(), owner, label, balance };
    this.#accounts.set(account.id, account);
    return account;
  }

  account(id: string): Account | undefined {
    return this.#accounts.get(id);
  }

  accountsOf(owner: string, { offset, limit }: Page): Account[] {
    return [...this.#accounts.values()].filter((account) => account.owner === owner).slice(offset, offset + limit);
  }

  rename(id: string, label: string): Account | undefined {
    const account = this.#accounts.get(id);
    return account === undefined ? undefined : this.#save({ ...account, label });
  }

  /** Newest first. */
  transfersOf(id: string, { offset, limit }: Page): Transfer[] {
    return this.#transfers
      .filter(({ from, to }) => from === id || to === id)
      .reverse()
      .slice(offset, offset + limit);
  }

  /** Undefined when the bank refuses the transfer. */
  transfer(from: string, to: string, amount: number): Transfer | undefined {
    const source = this.#accounts.get(from);
    const target = this.#accounts.get(to);
    if (source === undefined || target === undefined || source === target || source.balance < amount) {
      return undefined;
    }
    this.#save({ ...source, balance: source.balance - amount });
    this.#save({ ...target, balance: target.balance + amount });
    const transfer = { id: randomUUID(), from, to, amount, at: new Date().toISOString() };
    this.#transfers.push(transfer);
    return transfer;
  }

  #save(account: Account): Account {
    this.#accounts.set(account.id, account);
    return account;
  }
}

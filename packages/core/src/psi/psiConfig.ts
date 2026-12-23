type Role = "starter" | "joiner" | "either";

export interface Config {
  role: Role;
  verbose?: number;
}

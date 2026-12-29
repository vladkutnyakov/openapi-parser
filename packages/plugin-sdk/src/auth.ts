export interface AuthRule {
  target: 'header' | 'query' | 'cookie' | '{{location}}';
  name: string;
  value: string;
  basic?: boolean;
}

export interface AuthProvider {
  tokenFlow?: 'pkce' | 'client_credentials' | 'login';
  id: string;
  name: string;
  fields: { key: string; label: string; secret?: boolean; options?: string[]; optional?: boolean; defaultValue?: string }[];
  rules: AuthRule[];
}

export interface AuthProfile {
  id: string;
  name: string;
  origin: string;
  providerId: string;
  values: Record<string, string>;
  headers?: { name: string; value: string }[];
  remember?: boolean;
}

export interface RequestAuth {
  source: string;
  endpoint: string;
  anonymous: boolean;
}

export interface AuthService {
  registerProvider(provider: AuthProvider): () => void;
  list(source: string): { id: string; name: string; origin: string; available: boolean }[];
  selection(source: string, endpoint?: string): string;
  select(source: string, id: string, endpoint?: string): void;
  open(source: string, origin: string, providerId?: string, values?: Record<string, string>): void;
}

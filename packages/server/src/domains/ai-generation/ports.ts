export interface LLMRequest {
  prompt: string;
  systemPrompt?: string;
  targetType: "layout" | "content" | "machine";
  context?: Record<string, unknown>;
  maxTokens?: number;
}

export interface LLMResponse {
  response: unknown;
  model: string;
  tokens: number;
}

export interface LLMProvider {
  generate(req: LLMRequest): Promise<LLMResponse>;
}
export interface AISpecDTO {
  id: string;
  orgId: string;
  prompt: string;
  response: unknown;
  model: string;
  tokens: number;
  createdAt: Date;
}

export interface AIPipeline {
  generateLayout(
    orgId: string,
    prompt: string,
    context: Record<string, unknown>,
  ): Promise<AISpecDTO>;
  generateContent(orgId: string, contentType: string, prompt: string): Promise<AISpecDTO>;
  generateMachine(orgId: string, machineName: string, description: string): Promise<AISpecDTO>;
}

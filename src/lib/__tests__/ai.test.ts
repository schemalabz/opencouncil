import { aiChat, ResultWithUsage } from '../ai';
import Anthropic from '@anthropic-ai/sdk';

// Mock the Anthropic SDK
jest.mock('@anthropic-ai/sdk', () => {
  const mockCreate = jest.fn();
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      messages: {
        create: mockCreate
      }
    }))
  };
});

// Mock dotenv
jest.mock('dotenv', () => ({
  config: jest.fn()
}));

// Mock env.mjs (ESM module that jest can't import directly)
jest.mock('@/env.mjs', () => ({
  env: {}
}));

describe('aiChat', () => {
  // Use this for direct access to the mocked create function
  const mockCreate = ((Anthropic as unknown as jest.Mock).mock.results[0]?.value.messages.create || jest.fn()) as jest.Mock;
  
  beforeEach(() => {
    jest.clearAllMocks();

    // Set up default mock response
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: '{"answer": "mocked response"}' }],
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: "end_turn"
    });
  });

  it('should call Anthropic API with correct parameters', async () => {
    const systemPrompt = 'You are a helpful assistant';
    const userPrompt = 'Hello, world!';
    
    await aiChat(systemPrompt, userPrompt);
    
    expect(mockCreate).toHaveBeenCalledWith({
      model: "claude-sonnet-4-6",
      max_tokens: 8192,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userPrompt }
      ],
      temperature: 0
    });
  });

  it('sends structured outputs, effort and thinking, and no temperature when asked', async () => {
    const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };

    await aiChat('system', 'user', {
      model: 'claude-sonnet-5-5',
      maxTokens: 500,
      temperature: null,
      outputSchema: schema,
      effort: 'low',
      thinking: { type: 'between_tools' },
    });

    expect(mockCreate).toHaveBeenCalledWith({
      model: 'claude-sonnet-5-5',
      max_tokens: 500,
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
      thinking: { type: 'between_tools' },
      output_config: { format: { type: 'json_schema', schema }, effort: 'low' },
    });
  });

  it('should parse JSON response correctly', async () => {
    const expectedResponse = { answer: 'mocked response' };
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(expectedResponse) }],
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: "end_turn"
    });
    
    const result = await aiChat<{ answer: string }>('system', 'user');
    
    expect(result.result).toEqual(expectedResponse);
    expect(result.usage).toEqual({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0
    });
  });

  it('should throw error when response parsing fails', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: 'Not valid JSON' }],
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: "end_turn"
    });
    
    await expect(aiChat('system', 'user')).rejects.toThrow();
  });

  it('should throw error when content type is not text', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'image' as any, text: '' }],
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: "end_turn"
    });
    
    await expect(aiChat('system', 'user')).rejects.toThrow("No text response found in Claude's response");
  });

  it('should throw error when there are no content items', async () => {
    mockCreate.mockResolvedValue({
      content: [],
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: "end_turn"
    });
    
    await expect(aiChat('system', 'user')).rejects.toThrow("No content received from Claude");
  });

  it('throws when Claude refuses', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: '' }],
      usage: {
        input_tokens: 100,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: 'refusal'
    });

    await expect(aiChat('system', 'user')).rejects.toThrow('Claude refused to answer');
  });

  it('reports a refusal that comes with no content as a refusal', async () => {
    mockCreate.mockResolvedValue({
      content: [],
      usage: {
        input_tokens: 100,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: 'refusal'
    });

    await expect(aiChat('system', 'user')).rejects.toThrow('Claude refused to answer');
  });

  it('throws when the answer stops at max_tokens instead of continuing it', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: '{"items": [1, 2,' }],
      usage: {
        input_tokens: 100,
        output_tokens: 8192,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      stop_reason: 'max_tokens'
    });

    await expect(aiChat('system', 'user')).rejects.toThrow('Claude stopped at the max tokens of 8192');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('should rethrow API errors', async () => {
    const apiError = new Error('API error');
    mockCreate.mockRejectedValue(apiError);
    
    await expect(aiChat('system', 'user')).rejects.toThrow('API error');
  });
});
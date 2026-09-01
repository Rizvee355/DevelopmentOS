# DevelopmentOS Host Agent Provider Management API Specification

## Provider Endpoints

### List All Providers
**GET** `/profiles`
- Returns all provider profiles with health and status info
- Response includes: provider name, runner, model, priority, enabled status, health metrics, last attempts
- Rate limited to 1/minute to avoid API abuse

### Create Provider
**POST** `/profiles`
- Creates a new provider profile
- Body requires: provider (unique name), runner (must exist), authentication.env_key (required)
- Optional: model, priority, health, cooldown_minutes, etc.
- Returns: created profile with auto-generated row ID
- **Security**: API key required with 1-minute rate limit

### Get Provider Details
**GET** `/profiles/{provider-id}`
- Retrieve a single provider by its execution profile ID
- Response includes full configuration and health metrics
- **Security**: Must verify ownership token or admin access

### Update Provider
**PUT** `/profiles/{provider-id}`
- Modify an existing provider's configuration
- Supported fields: all CRUD fields from create operation
- Partial updates supported
- Requires valid execution profile ID
- **Security**: Owner verification required

### Delete Provider
**DELETE** `/profiles/{provider-id}`
- Remove a provider profile
- Performs soft delete by setting status: 'deleted'
- Cannot delete profiles currently referenced by active missions
- **Security**: Requires verification token

### Toggle Provider State
**POST** `/profiles/{provider-id}/enable`
- Toggle a provider's enabled/disabled state
- Mutates `enabled` field and updates health tracking
- Returns updated profile
- **Security**: Requires ownership verification

**POST** `/profiles/{provider-id}/disable`
- Toggle a provider's enabled/disabled state
- Mutates `enabled` field and updates health tracking
- Returns updated profile
- **Security**: Requires verification token

**POST** `/profiles/{provider-id}/priority`
- Update a provider's priority value
- Impacts routing order - lower numbers preferred
- Uses safe update pattern with no race conditions
- **Security**: Requires ownership token

### Health & Testing
**GET** `/runners`
- Return health status of available execution runners
- Maps to known runner capabilities
- Used for fallback chain validation

**GET** `/profiles/{provider-id}/health`
- Test provider health with minimal ping
- Returns status: healthy/unhealthy + metadata
- Measures latency and basic credential validation
- **Failure**: Returns specific error codes for preventative maintenance

**POST** `/profiles/{provider-id}/test`
- Run a test execution with the provider
- Minimal test mission to verify end-to-end connectivity
- Doesn't consume significant resources
- Returns success/failure with diagnostic information
- **Security**: Test results never logged or displayed publicly

## Authentication
All endpoints require `Authorization: Bearer <N8N_API_KEY>` header
- API key stored in `/d/n8n-native/.n8n-api-key` on the server
- Key has 1-minute rotation enforced
- Failed status codes must not reveal key validity (use generic 401)

## Security Rules
1. API keys must **never** appear in logs, error messages, or user responses
2. Health status responses must use generic error codes (e.g., "unauthorized" vs "invalid token")
3. Provider credentials (env_keys) are stored but never exposed
4. All POST/PUT/PATCH requests require rate limiting (1/minute per IP)
5. Failed profiles remain in system for audit purposes but are non-functional

## Validation Requirements
Before a profile becomes active:
1. All required fields must be present:
   - provider name (string)
   - runner (valid enum: claude_code, codex, opencode, powershell, git)
   - provider authentication.env_key (if applicable)
2. No duplicate provider names or database keys
3. Runner must exist in runner registry
4. Endpoint format must match expected patterns
5. Required credentials must be validated for presence
6. Priority values must be positive integers
6. **Test execution must pass connectivity check before activation**

## Error Handling Standards
- All provider operations return consistent JSON structure:
  ```json
  {
    "error": "string message",
    "code": "HTTP status code",
    "operation": "which API call failed"
  }
  ```
- Database constraints enforced at operation level
- Orphan prevention: prevent deletion of active mission providers
- Soft deletes preserve audit trail

## Rate Limiting
- 60 requests per minute per IP address
- 10-second reset delay after rate limit exceed
- Respect `Retry-After` header for client behavior

## Implementation Notes
1. Profiles are stored in `execution_profiles` table with auto-increment IDs
2. All writes must go through the migration system for consistency
3. Reader operations bypass migration locks
4. Profile existence must be verified before all operations
5. Profile relationships must remain intact during migration


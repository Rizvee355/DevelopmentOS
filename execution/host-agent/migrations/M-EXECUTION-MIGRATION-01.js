// DevelopmentOS Execution Profile Migration Script
// Migrates from launch-profiles.json to execution_profiles table
// Designed to be run once during system bootstrap or when provider definitions change

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

console.log('Starting DevelopmentOS Execution Profile Migration');
console.log('==================================================');

// Configuration
const LAUNCH_PROFILES_PATH = path.join(__dirname, 'launch-profiles.json');
const MIGRATION_PROGRESS_PATH = path.join(__dirname, 'migrations', 'progress.json');
const N8N_BASE_URL = 'http://127.0.0.1:5678';
const N8N_API_KEY_PATH = 'D:\n8n-native\.n8n-api-key';

try {
  // Read N8N API key
  const N8N_API_KEY = fs.readFileSync(N8N_API_KEY_PATH, 'utf8').trim();
  console.log('✓ Loaded N8N API key');

  // Read launch profiles
  if (!fs.existsSync(LAUNCH_PROFILES_PATH)) {
    throw new Error(`Launch profiles file not found: ${LAUNCH_PROFILES_PATH}`);
  }

  const launchProfilesData = JSON.parse(fs.readFileSync(LAUNCH_PROFILES_PATH, 'utf8'));
  const launchProfiles = launchProfilesData.profiles || {};
  console.log(`✓ Loaded ${Object.keys(launchProfiles).length} profiles from launch-profiles.json`);

  // Fetch current execution profiles from n8n
  const getProfilesCmd = `curl -s "${N8N_BASE_URL}/api/v1/data-tables/ZmRZgKOcHJ7iMyeI/rows?limit=1000&sortBy=${encodeURIComponent('createdAt:desc')}" -H "X-N8N-API-KEY: ${N8N_API_KEY}" -H "Content-Type: application/json"`;
  const profilesResponse = execSync(getProfilesCmd, { encoding: 'utf8' });
  const profilesData = JSON.parse(profilesResponse);
  const existingProfiles = profilesData.data || [];
  console.log(`✓ Found ${existingProfiles.length} existing execution profiles`);

  // Migration tracking
  const migrationResults = {
    timestamp: new Date().toISOString(),
    source: 'launch-profiles.json',
    total_source_profiles: Object.keys(launchProfiles).length,
    migrated: 0,
    skipped: 0,
    errors: [],
    migrated_ids: []
  };

  // Process each launch profile
  for (const [profileName, profileData] of Object.entries(launchProfiles)) {
    try {
      console.log(`\nProcessing profile: ${profileName}`);

      // Skip profiles without verified status (for safety)
      if (profileData.status !== 'verified') {
        console.log(`  ⚠ Skipping ${profileName} - status is ${profileData.status} (not verified)`);
        migrationResults.skipped++;
        continue;
      }

      // Prepare profile data for execution_profiles table
      const executionProfile = {
        tier: profileData.provider || 'unknown',
        runner: profileData.runner || 'unknown',
        provider: profileData.provider || 'unknown',
        model: profileData.model?.id || '',
        enabled: profileData.status === 'verified',
        priority: profileData.priority || 99,
        health: profileData.status === 'verified' ? 'healthy' : 'unknown',
        notes: profileData._doc?.purpose || '',
        timeout_count: 0,
        success_count: 0,
        fail_count: 0,
        consecutive_failures: 0,
        avg_latency_ms: 0,
        avg_runtime_ms: 0,
        avg_queue_wait_ms: 0,
        cost_score: 0,
        quality_score: 0,
        speed_score: 0,
        cooldown_minutes: 0,
        cooldown_until: '',
        last_attempt_at: '',
        last_success_at: '',
        last_failure_at: '',
        last_timeout_at: '',
        last_latency_ms: 0,
        endpoint_note: profileData.provider || '',
        time_window_start: '',
        time_window_end: ''
      };

      // Check if profile already exists (by provider+model combination)
      const existingProfile = existingProfiles.find(p =>
        p.provider === executionProfile.provider &&
        p.model === executionProfile.model
      );

      if (existingProfile) {
        console.log(`  → Updating existing profile ${existingProfile.provider}/${executionProfile.model}`);

        // Update existing profile
        const updateCmd = `curl -s -X PATCH "${N8N_BASE_URL}/api/v1/data-tables/ZmRZgKOcHJ7iMyeI/rows/update" -H "X-N8N-API-KEY: ${N8N_API_KEY}" -H "Content-Type: application/json" -d '{"filter":{"type":"and","filters":[{"columnName":"provider","condition":"eq","value":"${executionProfile.provider}"},{"columnName":"model","condition":"eq","value":"${executionProfile.model}"}]},"data":[${JSON.stringify([executionProfile])}]}'`;

        const updateResponse = execSync(updateCmd, { encoding: 'utf8' });
        const updateResult = JSON.parse(updateResponse);

        if (updateResult.error) {
          throw new Error(`Failed to update profile: ${updateResponse}`);
        }

        migrationResults.migrated_ids.push(existingProfile.id);
      } else {
        console.log(`  → Creating new profile ${executionProfile.provider}/${executionProfile.model}`);

        // Create new profile
        const createCmd = `curl -s -X POST "${N8N_BASE_URL}/api/v1/data-tables/ZmRZgKOcHJ7iMyeI/rows" -H "X-N8N-API-KEY: ${N8N_API_KEY}" -H "Content-Type: application/json" -d '{"data":[${JSON.stringify([executionProfile])}]}'`;

        const createResponse = execSync(createCmd, { encoding: 'utf8' });
        const createResult = JSON.parse(createResponse);

        if (createResult.error) {
          throw new Error(`Failed to create profile: ${createResponse}`);
        }

        migrationResults.migrated_ids.push(createResult.data[0].id);
      }

      migrationResults.migrated++;
      console.log(`  ✓ Successfully processed ${profileName}`);

    } catch (error) {
      console.error(`  ✗ Error processing ${profileName}: ${error.message}`);
      migrationResults.errors.push({
        profile: profileName,
        error: error.message
      });
      migrationResults.skipped++;
    }
  }

  // Write migration progress
  fs.writeFileSync(MIGRATION_PROGRESS_PATH, JSON.stringify(migrationResults, null, 2));

  console.log(`\nMigration Complete:`);
  console.log(`  Total source profiles: ${migrationResults.total_source_profiles}`);
  console.log(`  Migrated: ${migrationResults.migrated}`);
  console.log(`  Skipped: ${migrationResults.skipped}`);
  console.log(`  Errors: ${migrationResults.errors.length}`);

  if (migrationResults.errors.length > 0) {
    console.log(`\nErrors:`);
    migrationResults.errors.forEach(err => {
      console.log(`  - ${err.profile}: ${err.error}`);
    });
  }

  console.log(`\nProgress saved to: ${MIGRATION_PROGRESS_PATH}`);
  console.log('✓ Migration script completed successfully');

} catch (error) {
  console.error(`✗ Migration failed: ${error.message}`);
  process.exit(1);
}

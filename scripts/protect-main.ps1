$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$repo = gh api 'repos/{owner}/{repo}' | ConvertFrom-Json
$viewer = gh api user --jq '.login'
if ($repo.owner.type -ne 'User' -or $repo.owner.login -ne $viewer) {
    throw 'Run this from a personal repository authenticated as its owner.'
}

$name = 'Owner-only updates to main'
$rules = @(gh api 'repos/{owner}/{repo}/rulesets' | ConvertFrom-Json)
if (@($rules | Where-Object name -eq $name).Count) {
    throw 'A ruleset with this name already exists. Inspect it under Settings > Rules > Rulesets.'
}

@{
    name = $name
    target = 'branch'
    enforcement = 'active'
    conditions = @{ ref_name = @{ include = @('refs/heads/main'); exclude = @() } }
    bypass_actors = @(@{ actor_id = 5; actor_type = 'RepositoryRole'; bypass_mode = 'always' })
    rules = @(@{ type = 'update'; parameters = @{ update_allows_fetch_and_merge = $false } }, @{ type = 'deletion' }, @{ type = 'non_fast_forward' })
} | ConvertTo-Json -Depth 8 -Compress | gh api --method POST 'repos/{owner}/{repo}/rulesets' --input - --jq '{id, name, enforcement}'

/**
 * Bibliothèque de snippets RP intégrés (FiveM / ESX Legacy / ox_lib / oxmysql / PowerShell).
 * Les snippets utilisateur sont stockés à part (userData/snippets.json) et éditables.
 */
module.exports = [
  {
    id: 'fx-manifest',
    category: 'Resource',
    title: 'fxmanifest.lua (ESX + ox_lib + oxmysql)',
    lang: 'lua',
    code: `-- fxmanifest.lua
fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'mon_script'
author 'ZOX'
version '1.0.0'

shared_scripts {
    '@es_extended/imports.lua',
    '@ox_lib/init.lua',
    'config.lua',
}

client_scripts {
    'client/*.lua',
}

server_scripts {
    '@oxmysql/lib/MySQL.lua',
    'server/*.lua',
}

dependencies {
    'es_extended',
    'ox_lib',
    'oxmysql',
}
`
  },
  {
    id: 'config',
    category: 'Resource',
    title: 'structured config.lua',
    lang: 'lua',
    code: `-- config.lua
Config = {}

Config.Debug = false
Config.Locale = 'en'

Config.Job = 'mechanic'          -- required job (nil = everyone)
Config.MaxDistance = 3.0         -- max distance to interact (validated server-side)
Config.Cooldown = 10             -- seconds between two actions

Config.Points = {
    { label = 'Workshop', coords = vec3(-211.5, -1324.3, 30.9), heading = 90.0 },
}

Config.Prices = {
    repair = 500,
    clean = 150,
}
`
  },
  {
    id: 'server-event-secure',
    category: 'Server',
    title: 'Secure server event (source, distance, cooldown)',
    lang: 'lua',
    code: `-- server/main.lua
local cooldowns = {}

local function isNearPoint(src, maxDist)
    local ped = GetPlayerPed(src)
    if ped == 0 then return false end
    local pos = GetEntityCoords(ped)
    for _, p in ipairs(Config.Points) do
        if #(pos - p.coords) <= maxDist then return true end
    end
    return false
end

RegisterNetEvent('my_script:server:repair', function()
    local src = source
    local xPlayer = ESX.GetPlayerFromId(src)
    if not xPlayer then return end

    -- Anti-spam cooldown
    local now = os.time()
    if cooldowns[src] and now - cooldowns[src] < Config.Cooldown then return end
    cooldowns[src] = now

    -- Job + distance validated server-side (never trust the client)
    if Config.Job and xPlayer.job.name ~= Config.Job then return end
    if not isNearPoint(src, Config.MaxDistance) then
        print(('[my_script] %s (%s) out of range — suspicious attempt'):format(GetPlayerName(src), src))
        return
    end

    local price = Config.Prices.repair
    if xPlayer.getMoney() < price then
        return TriggerClientEvent('ox_lib:notify', src, { type = 'error', description = 'Not enough money' })
    end

    xPlayer.removeMoney(price, 'Repair')
    TriggerClientEvent('ox_lib:notify', src, { type = 'success', description = ('Repaired for $%s'):format(price) })
end)

AddEventHandler('playerDropped', function()
    cooldowns[source] = nil
end)
`
  },
  {
    id: 'ox-callback',
    category: 'Server',
    title: 'Callback ox_lib (client ↔ serveur)',
    lang: 'lua',
    code: `-- server/callbacks.lua
lib.callback.register('mon_script:getInventoryCount', function(source, item)
    if type(item) ~= 'string' or #item > 50 then return 0 end
    local xPlayer = ESX.GetPlayerFromId(source)
    if not xPlayer then return 0 end
    local data = xPlayer.getInventoryItem(item)
    return data and data.count or 0
end)

-- client/main.lua
local count = lib.callback.await('mon_script:getInventoryCount', false, 'bread')
print(('Pain : %d'):format(count))
`
  },
  {
    id: 'oxmysql',
    category: 'Database',
    title: 'oxmysql queries (await, prepare, insert, transaction)',
    lang: 'lua',
    code: `-- server/db.lua
-- SELECT several rows
local rows = MySQL.query.await('SELECT id, label, price FROM my_script_items WHERE owner = ?', { identifier })

-- SELECT a single value
local balance = MySQL.scalar.await('SELECT balance FROM my_script_accounts WHERE owner = ?', { identifier })

-- Prepared query (faster when repeated)
local row = MySQL.prepare.await('SELECT * FROM my_script_accounts WHERE owner = ? LIMIT 1', { identifier })

-- INSERT → returns the id
local insertId = MySQL.insert.await('INSERT INTO my_script_items (owner, label, price) VALUES (?, ?, ?)', {
    identifier, label, price
})

-- UPDATE → returns the number of affected rows
local affected = MySQL.update.await('UPDATE my_script_accounts SET balance = balance - ? WHERE owner = ? AND balance >= ?', {
    amount, identifier, amount
})
if affected == 0 then return false end -- insufficient balance (atomic)

-- Transaction
local ok = MySQL.transaction.await({
    { query = 'UPDATE my_script_accounts SET balance = balance - ? WHERE owner = ?', values = { amount, from } },
    { query = 'UPDATE my_script_accounts SET balance = balance + ? WHERE owner = ?', values = { amount, to } },
})
`
  },
  {
    id: 'sql-table',
    category: 'Database',
    title: 'Table SQL MariaDB (index, FK, timestamps)',
    lang: 'sql',
    code: `-- sql/install.sql
CREATE TABLE IF NOT EXISTS \`mon_script_accounts\` (
    \`id\`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
    \`owner\`      VARCHAR(60)  NOT NULL,
    \`balance\`    INT          NOT NULL DEFAULT 0,
    \`created_at\` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    \`updated_at\` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uk_owner\` (\`owner\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS \`mon_script_items\` (
    \`id\`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
    \`owner\`      VARCHAR(60)  NOT NULL,
    \`label\`      VARCHAR(100) NOT NULL,
    \`price\`      INT UNSIGNED NOT NULL DEFAULT 0,
    \`created_at\` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (\`id\`),
    KEY \`idx_owner\` (\`owner\`),
    CONSTRAINT \`fk_items_owner\` FOREIGN KEY (\`owner\`) REFERENCES \`mon_script_accounts\` (\`owner\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`
  },
  {
    id: 'client-loop',
    category: 'Client',
    title: 'Optimised client loop (dynamic sleep + marker)',
    lang: 'lua',
    code: `-- client/main.lua
CreateThread(function()
    while true do
        local sleep = 1000
        local ped = PlayerPedId()
        local pos = GetEntityCoords(ped)

        for _, point in ipairs(Config.Points) do
            local dist = #(pos - point.coords)
            if dist < 20.0 then
                sleep = 0
                DrawMarker(2, point.coords.x, point.coords.y, point.coords.z, 0, 0, 0, 0, 0, 0,
                    0.3, 0.3, 0.3, 255, 140, 0, 180, false, true, 2, false, nil, nil, false)
                if dist < 1.5 then
                    lib.showTextUI('[E] ' .. point.label)
                    if IsControlJustReleased(0, 38) then
                        TriggerServerEvent('mon_script:server:repair')
                    end
                else
                    lib.hideTextUI()
                end
            end
        end

        Wait(sleep)
    end
end)
`
  },
  {
    id: 'ox-target',
    category: 'Client',
    title: 'Zone ox_target',
    lang: 'lua',
    code: `-- client/target.lua
for i, point in ipairs(Config.Points) do
    exports.ox_target:addBoxZone({
        name = ('my_script_%d'):format(i),
        coords = point.coords,
        size = vec3(1.5, 1.5, 2.0),
        rotation = point.heading or 0.0,
        debug = Config.Debug,
        options = {
            {
                name = 'my_script_repair',
                icon = 'fa-solid fa-wrench',
                label = 'Repair the vehicle',
                groups = Config.Job and { [Config.Job] = 0 } or nil,
                distance = 2.0,
                onSelect = function()
                    TriggerServerEvent('my_script:server:repair')
                end,
            },
        },
    })
end
`
  },
  {
    id: 'nui',
    category: 'NUI',
    title: 'NUI minimal (Lua ↔ JS)',
    lang: 'lua',
    code: `-- client/nui.lua   (add to fxmanifest: ui_page 'html/index.html' and files { 'html/**' })
local open = false

local function toggle(state)
    open = state
    SetNuiFocus(state, state)
    SendNUIMessage({ action = 'toggle', state = state })
end

RegisterCommand('mymenu', function() toggle(not open) end, false)

RegisterNUICallback('close', function(_, cb)
    toggle(false)
    cb('ok')
end)

RegisterNUICallback('buy', function(data, cb)
    TriggerServerEvent('my_script:server:buy', data.item) -- validated server-side!
    cb('ok')
end)

--[[ html/index.html
<div id="app" style="display:none">
  <button onclick="post('buy', { item: 'bread' })">Buy</button>
  <button onclick="post('close')">Close</button>
</div>
<script>
  const res = GetParentResourceName();
  const post = (n, d = {}) => fetch('https://' + res + '/' + n, { method: 'POST', body: JSON.stringify(d) });
  window.addEventListener('message', (e) => {
    if (e.data.action === 'toggle') document.getElementById('app').style.display = e.data.state ? 'block' : 'none';
  });
  document.addEventListener('keyup', (e) => e.key === 'Escape' && post('close'));
</script>
]]
`
  },
  {
    id: 'admin-command',
    category: 'Server',
    title: 'Admin command with ACE / ESX group',
    lang: 'lua',
    code: `-- server/commands.lua
ESX.RegisterCommand('giveitemsafe', 'admin', function(xPlayer, args, showError)
    local target = args.playerId
    if not target then return showError('Player not found') end
    target.addInventoryItem(args.item, args.count)
    print(('[ADMIN] %s gave %sx %s to %s'):format(
        xPlayer and xPlayer.getName() or 'console', args.count, args.item, target.getName()))
end, true, {
    help = 'Give an item (admin log)',
    validate = true,
    arguments = {
        { name = 'playerId', help = 'Player ID', type = 'player' },
        { name = 'item', help = 'Item name', type = 'item' },
        { name = 'count', help = 'Amount', type = 'number' },
    },
})
`
  },
  {
    id: 'server-cfg',
    category: 'Configuration',
    title: 'server.cfg block (ensure order)',
    lang: 'ini',
    code: `# server.cfg — recommended order
set mysql_connection_string "mysql://root:CHANGE_ME@127.0.0.1/es_extended?charset=utf8mb4"

ensure oxmysql
ensure ox_lib
ensure es_extended
ensure ox_inventory
ensure ox_target

# [scripts]
ensure my_script

# Permissions
add_ace group.admin command allow
add_principal identifier.license:XXXXXXXX group.admin

setr ox:locale en
sv_maxclients 64
`
  },
  {
    id: 'ps-backup',
    category: 'PowerShell',
    title: 'Back up resources + database',
    lang: 'powershell',
    code: `# Back up the resources + MariaDB dump (adjust the paths)
$stamp   = Get-Date -Format 'yyyyMMdd_HHmm'
$dest    = "D:\\backups\\$stamp"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

Compress-Archive -Path 'D:\\server-data\\resources' -DestinationPath "$dest\\resources.zip" -Force

$dump = 'C:\\Program Files\\MariaDB 11.4\\bin\\mysqldump.exe'
if (Test-Path $dump) {
    & $dump --user=root --single-transaction --routines es_extended --result-file="$dest\\es_extended.sql"
}

# Rotation: keep the last 14 backups
Get-ChildItem 'D:\\backups' -Directory | Sort-Object Name -Descending | Select-Object -Skip 14 |
    ForEach-Object { Write-Output "To delete by hand: $($_.FullName)" }

Write-Output "Backup finished → $dest"
`
  },
  {
    id: 'ps-diag',
    category: 'PowerShell',
    title: 'Server diagnosis (ports, processes, disk space)',
    lang: 'powershell',
    code: `# Quick diagnosis of the server environment
Get-Process FXServer, mysqld, mariadbd, ollama -ErrorAction SilentlyContinue |
    Select-Object Name, Id, @{n='RAM(MB)';e={[math]::Round($_.WorkingSet64/1MB)}}, StartTime | Format-Table -AutoSize

Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object LocalPort -in 30120, 40120, 3306, 11434 |
    Select-Object LocalAddress, LocalPort, OwningProcess | Format-Table -AutoSize

Get-PSDrive -PSProvider FileSystem |
    Select-Object Name, @{n='Free(GB)';e={[math]::Round($_.Free/1GB,1)}}, @{n='Used(GB)';e={[math]::Round($_.Used/1GB,1)}} | Format-Table -AutoSize
`
  }
];

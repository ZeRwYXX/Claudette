/**
 * Bibliothèque de snippets RP intégrés (FiveM / ESX Legacy / ox_lib / oxmysql / PowerShell).
 * Les snippets utilisateur sont stockés à part (userData/snippets.json) et éditables.
 */
module.exports = [
  {
    id: 'fx-manifest',
    category: 'Ressource',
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
    category: 'Ressource',
    title: 'config.lua structuré',
    lang: 'lua',
    code: `-- config.lua
Config = {}

Config.Debug = false
Config.Locale = 'fr'

Config.Job = 'mechanic'          -- job requis (nil = tout le monde)
Config.MaxDistance = 3.0         -- distance max pour interagir (validée côté serveur)
Config.Cooldown = 10             -- secondes entre deux actions

Config.Points = {
    { label = 'Atelier', coords = vec3(-211.5, -1324.3, 30.9), heading = 90.0 },
}

Config.Prices = {
    repair = 500,
    clean = 150,
}
`
  },
  {
    id: 'server-event-secure',
    category: 'Serveur',
    title: 'Event serveur sécurisé (source, distance, cooldown)',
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

RegisterNetEvent('mon_script:server:repair', function()
    local src = source
    local xPlayer = ESX.GetPlayerFromId(src)
    if not xPlayer then return end

    -- Cooldown anti-spam
    local now = os.time()
    if cooldowns[src] and now - cooldowns[src] < Config.Cooldown then return end
    cooldowns[src] = now

    -- Job + distance validés côté serveur (jamais confiance au client)
    if Config.Job and xPlayer.job.name ~= Config.Job then return end
    if not isNearPoint(src, Config.MaxDistance) then
        print(('[mon_script] %s (%s) hors zone — tentative suspecte'):format(GetPlayerName(src), src))
        return
    end

    local price = Config.Prices.repair
    if xPlayer.getMoney() < price then
        return TriggerClientEvent('ox_lib:notify', src, { type = 'error', description = 'Pas assez d\\'argent' })
    end

    xPlayer.removeMoney(price, 'Réparation')
    TriggerClientEvent('ox_lib:notify', src, { type = 'success', description = ('Réparé pour %s$'):format(price) })
end)

AddEventHandler('playerDropped', function()
    cooldowns[source] = nil
end)
`
  },
  {
    id: 'ox-callback',
    category: 'Serveur',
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
    category: 'Base de données',
    title: 'Requêtes oxmysql (await, prepare, insert, transaction)',
    lang: 'lua',
    code: `-- server/db.lua
-- SELECT multiple lignes
local rows = MySQL.query.await('SELECT id, label, price FROM mon_script_items WHERE owner = ?', { identifier })

-- SELECT une seule valeur
local balance = MySQL.scalar.await('SELECT balance FROM mon_script_accounts WHERE owner = ?', { identifier })

-- Requête préparée (plus rapide si répétée)
local row = MySQL.prepare.await('SELECT * FROM mon_script_accounts WHERE owner = ? LIMIT 1', { identifier })

-- INSERT → renvoie l'id
local insertId = MySQL.insert.await('INSERT INTO mon_script_items (owner, label, price) VALUES (?, ?, ?)', {
    identifier, label, price
})

-- UPDATE → renvoie le nombre de lignes affectées
local affected = MySQL.update.await('UPDATE mon_script_accounts SET balance = balance - ? WHERE owner = ? AND balance >= ?', {
    amount, identifier, amount
})
if affected == 0 then return false end -- solde insuffisant (atomique)

-- Transaction
local ok = MySQL.transaction.await({
    { query = 'UPDATE mon_script_accounts SET balance = balance - ? WHERE owner = ?', values = { amount, from } },
    { query = 'UPDATE mon_script_accounts SET balance = balance + ? WHERE owner = ?', values = { amount, to } },
})
`
  },
  {
    id: 'sql-table',
    category: 'Base de données',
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
    title: 'Boucle client optimisée (sleep dynamique + marker)',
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
        name = ('mon_script_%d'):format(i),
        coords = point.coords,
        size = vec3(1.5, 1.5, 2.0),
        rotation = point.heading or 0.0,
        debug = Config.Debug,
        options = {
            {
                name = 'mon_script_repair',
                icon = 'fa-solid fa-wrench',
                label = 'Réparer le véhicule',
                groups = Config.Job and { [Config.Job] = 0 } or nil,
                distance = 2.0,
                onSelect = function()
                    TriggerServerEvent('mon_script:server:repair')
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
    code: `-- client/nui.lua   (ajouter dans fxmanifest : ui_page 'html/index.html' et files { 'html/**' })
local open = false

local function toggle(state)
    open = state
    SetNuiFocus(state, state)
    SendNUIMessage({ action = 'toggle', state = state })
end

RegisterCommand('monmenu', function() toggle(not open) end, false)

RegisterNUICallback('close', function(_, cb)
    toggle(false)
    cb('ok')
end)

RegisterNUICallback('buy', function(data, cb)
    TriggerServerEvent('mon_script:server:buy', data.item) -- validé côté serveur !
    cb('ok')
end)

--[[ html/index.html
<div id="app" style="display:none">
  <button onclick="post('buy', { item: 'bread' })">Acheter</button>
  <button onclick="post('close')">Fermer</button>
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
    category: 'Serveur',
    title: 'Commande admin avec ACE / groupe ESX',
    lang: 'lua',
    code: `-- server/commands.lua
ESX.RegisterCommand('giveitemsafe', 'admin', function(xPlayer, args, showError)
    local target = args.playerId
    if not target then return showError('Joueur introuvable') end
    target.addInventoryItem(args.item, args.count)
    print(('[ADMIN] %s a donné %sx %s à %s'):format(
        xPlayer and xPlayer.getName() or 'console', args.count, args.item, target.getName()))
end, true, {
    help = 'Donner un item (log admin)',
    validate = true,
    arguments = {
        { name = 'playerId', help = 'ID joueur', type = 'player' },
        { name = 'item', help = 'Nom de l\\'item', type = 'item' },
        { name = 'count', help = 'Quantité', type = 'number' },
    },
})
`
  },
  {
    id: 'server-cfg',
    category: 'Configuration',
    title: 'Bloc server.cfg (ordre des ensure)',
    lang: 'ini',
    code: `# server.cfg — ordre recommandé
set mysql_connection_string "mysql://root:CHANGE_MOI@127.0.0.1/es_extended?charset=utf8mb4"

ensure oxmysql
ensure ox_lib
ensure es_extended
ensure ox_inventory
ensure ox_target

# [scripts]
ensure mon_script

# Permissions
add_ace group.admin command allow
add_principal identifier.license:XXXXXXXX group.admin

setr ox:locale fr
sv_maxclients 64
`
  },
  {
    id: 'ps-backup',
    category: 'PowerShell',
    title: 'Backup ressources + base de données',
    lang: 'powershell',
    code: `# Backup des ressources + dump MariaDB (adapter les chemins)
$stamp   = Get-Date -Format 'yyyyMMdd_HHmm'
$dest    = "P:\\backups\\$stamp"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

Compress-Archive -Path 'P:\\server-data\\resources' -DestinationPath "$dest\\resources.zip" -Force

$dump = 'C:\\Program Files\\MariaDB 11.4\\bin\\mysqldump.exe'
if (Test-Path $dump) {
    & $dump --user=root --single-transaction --routines es_extended --result-file="$dest\\es_extended.sql"
}

# Rotation : garde les 14 derniers backups
Get-ChildItem 'P:\\backups' -Directory | Sort-Object Name -Descending | Select-Object -Skip 14 |
    ForEach-Object { Write-Output "À supprimer manuellement : $($_.FullName)" }

Write-Output "Backup terminé → $dest"
`
  },
  {
    id: 'ps-diag',
    category: 'PowerShell',
    title: 'Diagnostic serveur (ports, processus, espace disque)',
    lang: 'powershell',
    code: `# Diagnostic rapide de l'environnement RP
Get-Process FXServer, mysqld, mariadbd, ollama -ErrorAction SilentlyContinue |
    Select-Object Name, Id, @{n='RAM(Mo)';e={[math]::Round($_.WorkingSet64/1MB)}}, StartTime | Format-Table -AutoSize

Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object LocalPort -in 30120, 40120, 3306, 11434 |
    Select-Object LocalAddress, LocalPort, OwningProcess | Format-Table -AutoSize

Get-PSDrive -PSProvider FileSystem |
    Select-Object Name, @{n='Libre(Go)';e={[math]::Round($_.Free/1GB,1)}}, @{n='Utilisé(Go)';e={[math]::Round($_.Used/1GB,1)}} | Format-Table -AutoSize
`
  }
];

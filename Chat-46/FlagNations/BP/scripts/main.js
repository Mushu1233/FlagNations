import { world, system, ItemStack } from "@minecraft/server";
import { ActionFormData, ModalFormData, MessageFormData } from "@minecraft/server-ui";

const FLAG_ID = "flagnations:flag";
const SEAL_ID = "flagnations:seal";
const STATE_RAISED = "flagnations:raised";
const STATE_COLOR = "flagnations:color";
const MAX_RAISED = 3;

const COUNTRY_KEY = "flagnations:countries";
const NEXT_ID_KEY = "flagnations:next_id";

const FOUND_RADIUS = 48;
const CITIZEN_RADIUS = 64;
const MIN_VILLAGERS = 3;
const VILLAGER_PICK_RADIUS = 24;

const COLORS = [
  { dye: "minecraft:white_dye", name: "Белый" },
  { dye: "minecraft:orange_dye", name: "Оранжевый" },
  { dye: "minecraft:magenta_dye", name: "Пурпурный" },
  { dye: "minecraft:light_blue_dye", name: "Голубой" },
  { dye: "minecraft:yellow_dye", name: "Жёлтый" },
  { dye: "minecraft:lime_dye", name: "Лаймовый" },
  { dye: "minecraft:pink_dye", name: "Розовый" },
  { dye: "minecraft:gray_dye", name: "Серый" },
  { dye: "minecraft:light_gray_dye", name: "Светло-серый" },
  { dye: "minecraft:cyan_dye", name: "Бирюзовый" },
  { dye: "minecraft:purple_dye", name: "Фиолетовый" },
  { dye: "minecraft:blue_dye", name: "Синий" },
  { dye: "minecraft:brown_dye", name: "Коричневый" },
  { dye: "minecraft:green_dye", name: "Зелёный" },
  { dye: "minecraft:red_dye", name: "Красный" },
  { dye: "minecraft:black_dye", name: "Чёрный" }
];

const DYE_TO_INDEX = {};
COLORS.forEach((c, i) => {
  DYE_TO_INDEX[c.dye] = i;
});
DYE_TO_INDEX["minecraft:silver_dye"] = 8;

const RAISED_LABELS = ["опущен", "поднят на 1/3", "поднят на 2/3", "поднят полностью"];

const menuBusy = new Set();

function waitTicks(ticks) {
  return new Promise((resolve) => {
    system.runTimeout(() => resolve(undefined), ticks);
  });
}

function loadCountries() {
  try {
    const raw = world.getDynamicProperty(COUNTRY_KEY);
    if (typeof raw !== "string" || raw.length === 0) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function saveCountries(list) {
  try {
    world.setDynamicProperty(COUNTRY_KEY, JSON.stringify(list));
  } catch (e) {
  }
}

function keyOf(loc, dimId) {
  return `${dimId}|${Math.floor(loc.x)}|${Math.floor(loc.y)}|${Math.floor(loc.z)}`;
}

function findCountryByCapital(countries, key) {
  for (const c of countries) {
    if (c && c.capital && c.capital.key === key) return c;
  }
  return null;
}

function findCountryById(countries, id) {
  for (const c of countries) {
    if (c && c.id === id) return c;
  }
  return null;
}

function fmtDate(ts) {
  try {
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    return `${dd}.${mm}.${d.getFullYear()}`;
  } catch (e) {
    return "?";
  }
}

function safePlaySound(player, id) {
  try {
    player.playSound(id);
  } catch (e) {
  }
}

function countVillagers(dim, loc, radius) {
  let total = 0;
  for (const type of ["minecraft:villager_v2", "minecraft:villager"]) {
    try {
      const list = dim.getEntities({ location: loc, maxDistance: radius, type: type });
      total += list.length;
    } catch (e) {
    }
  }
  return total;
}

function capitalCenter(capital) {
  return { x: capital.x + 0.5, y: capital.y + 1, z: capital.z + 0.5 };
}

function countCitizens(country) {
  if (!country || !country.capital) return 0;
  try {
    const dim = world.getDimension(country.capital.dim);
    return countVillagers(dim, capitalCenter(country.capital), CITIZEN_RADIUS);
  } catch (e) {
    return 0;
  }
}

function canLead(player, country) {
  if (!country) return false;
  return country.president === player.name || country.founder === player.name;
}

function presidentLabel(country) {
  if (!country) return "нет";
  if (country.presidentEntityId) return "Житель-президент";
  return country.president ? country.president : "нет (выборы не проведены)";
}

function pushHistory(country, name, isVillager) {
  if (!Array.isArray(country.presidents)) country.presidents = [];
  const last = country.presidents[country.presidents.length - 1];
  if (last && last.to === null) last.to = Date.now();
  country.presidents.push({ name: name, from: Date.now(), to: null, isVillager: !!isVillager });
}

function moveFlag(player, loc, dimId, delta) {
  try {
    const b = world.getDimension(dimId).getBlock(loc);
    if (!b || b.typeId !== FLAG_ID) return;
    const cur = b.permutation.getState(STATE_RAISED) ?? 0;
    const next = Math.max(0, Math.min(MAX_RAISED, cur + delta));
    if (next === cur) {
      player.onScreenDisplay.setActionBar(delta > 0 ? "Флаг уже поднят до максимума" : "Флаг уже опущен");
      return;
    }
    b.setPermutation(b.permutation.withState(STATE_RAISED, next));
    player.onScreenDisplay.setActionBar(`Флаг ${RAISED_LABELS[next]}`);
    safePlaySound(player, "random.pop");
  } catch (e) {
  }
}

function paintFlag(player, loc, dimId, idx) {
  try {
    const b = world.getDimension(dimId).getBlock(loc);
    if (!b || b.typeId !== FLAG_ID) return;
    b.setPermutation(b.permutation.withState(STATE_COLOR, idx));

    try {
      const invComp = player.getComponent("minecraft:inventory");
      const container = invComp ? invComp.container : undefined;
      const slot = player.selectedSlotIndex !== undefined ? player.selectedSlotIndex : player.selectedSlot;
      if (container && slot !== undefined) {
        const held = container.getItem(slot);
        if (held && typeof held.typeId === "string" && held.typeId.endsWith("_dye")) {
          if (held.amount > 1) {
            held.amount = held.amount - 1;
            container.setItem(slot, held);
          } else {
            container.setItem(slot, undefined);
          }
        }
      }
    } catch (e) {
    }

    player.onScreenDisplay.setActionBar(`Флаг перекрашен: ${COLORS[idx].name.toLowerCase()}`);
    safePlaySound(player, "random.orb");
  } catch (e) {
  }
}

async function foundCountry(player, loc, dimId) {
  let b;
  try {
    b = world.getDimension(dimId).getBlock(loc);
  } catch (e) {
    return;
  }
  if (!b || b.typeId !== FLAG_ID) {
    player.sendMessage("§cФлаг не найден.");
    return;
  }

  const key = keyOf(loc, dimId);
  let countries = loadCountries();
  if (findCountryByCapital(countries, key)) {
    player.sendMessage("§cЭтот флаг уже является столицей страны.");
    return;
  }

  const colorIdx = b.permutation.getState(STATE_COLOR) ?? 0;
  const dim = world.getDimension(dimId);
  const center = { x: loc.x + 0.5, y: loc.y + 1, z: loc.z + 0.5 };
  const villagers = countVillagers(dim, center, FOUND_RADIUS);
  if (villagers < MIN_VILLAGERS) {
    player.sendMessage(`§cДля основания страны нужно минимум ${MIN_VILLAGERS} жителя в радиусе ${FOUND_RADIUS} блоков от флага. Сейчас рядом: ${villagers}.`);
    return;
  }

  await waitTicks(5);

  let res;
  try {
    res = await new ModalFormData()
      .title("Основание страны")
      .textField("Название страны", "Например, Златогорье")
      .show(player);
  } catch (e) {
    return;
  }
  if (!res || res.canceled) return;

  const raw = Array.isArray(res.formValues) ? res.formValues[0] : "";
  const name = String(raw === undefined || raw === null ? "" : raw)
    .replace(/§./g, "")
    .trim()
    .slice(0, 24);
  if (name.length < 2) {
    player.sendMessage("§cНазвание слишком короткое (нужно минимум 2 символа).");
    return;
  }

  countries = loadCountries();
  if (findCountryByCapital(countries, key)) {
    player.sendMessage("§cЭтот флаг уже является столицей страны.");
    return;
  }
  if (countries.some((c) => c && typeof c.name === "string" && c.name.toLowerCase() === name.toLowerCase())) {
    player.sendMessage("§cСтрана с таким названием уже существует.");
    return;
  }

  let id = Number(world.getDynamicProperty(NEXT_ID_KEY) ?? 1);
  if (!Number.isFinite(id) || id < 1) id = 1;
  try {
    world.setDynamicProperty(NEXT_ID_KEY, id + 1);
  } catch (e) {
  }

  const country = {
    id: id,
    name: name,
    color: colorIdx,
    capital: { key: key, x: loc.x, y: loc.y, z: loc.z, dim: dimId },
    founder: player.name,
    president: player.name,
    presidentEntityId: null,
    presidents: [{ name: player.name, from: Date.now(), to: null, isVillager: false }],
    founded: Date.now()
  };
  countries.push(country);
  saveCountries(countries);

  world.sendMessage(`§6[FlagNations] §fСтрана «${country.name}» основана! Первый президент: ${player.name}. Жителей рядом: ${villagers}.`);
  safePlaySound(player, "random.levelup");
  try {
    dim.spawnParticle("minecraft:totem_particle", center);
  } catch (e) {
  }
  try {
    dim.playSound("random.levelup", center, { volume: 1, pitch: 1 });
  } catch (e) {
  }
}

async function electPlayer(player, countryId) {
  const countries = loadCountries();
  const country = findCountryById(countries, countryId);
  if (!country) {
    player.sendMessage("§cСтрана не найдена.");
    return;
  }
  if (!canLead(player, country)) {
    player.sendMessage("§cТолько основатель или действующий президент может назначать нового президента.");
    return;
  }

  const names = world.getAllPlayers().map((p) => p.name);
  if (names.length === 0) return;
  let defaultIndex = names.indexOf(country.president);
  if (defaultIndex < 0) defaultIndex = 0;

  await waitTicks(5);

  let res;
  try {
    res = await new ModalFormData()
      .title("Новый президент")
      .dropdown("Выберите игрока", names, defaultIndex)
      .show(player);
  } catch (e) {
    return;
  }
  if (!res || res.canceled) return;

  const chosenIndex = Number(res.formValues[0]);
  if (!Number.isFinite(chosenIndex) || chosenIndex < 0 || chosenIndex >= names.length) return;
  const newName = names[chosenIndex];

  const fresh = loadCountries();
  const c = findCountryById(fresh, countryId);
  if (!c || !canLead(player, c)) return;
  if (c.president === newName && !c.presidentEntityId) {
    player.sendMessage(`§e${newName} уже является президентом.`);
    return;
  }

  const oldVillagerId = c.presidentEntityId;
  if (oldVillagerId) {
    try {
      const dim = world.getDimension(c.capital ? c.capital.dim : player.dimension.id);
      const old = dim.getEntity(oldVillagerId);
      if (old) old.nameTag = "";
    } catch (e) {
    }
  }

  pushHistory(c, newName, false);
  c.president = newName;
  c.presidentEntityId = null;
  saveCountries(fresh);

  world.sendMessage(`§6[FlagNations] §fНовый президент страны «${c.name}»: ${newName}.`);
  safePlaySound(player, "random.levelup");
}

function electVillager(player, countryId) {
  const countries = loadCountries();
  const country = findCountryById(countries, countryId);
  if (!country) {
    player.sendMessage("§cСтрана не найдена.");
    return;
  }
  if (!canLead(player, country)) {
    player.sendMessage("§cТолько основатель или действующий президент может назначать нового президента.");
    return;
  }

  let nearest = null;
  let bestDist = VILLAGER_PICK_RADIUS * VILLAGER_PICK_RADIUS;
  const pLoc = player.location;
  for (const type of ["minecraft:villager_v2", "minecraft:villager"]) {
    let list = [];
    try {
      list = player.dimension.getEntities({ location: pLoc, maxDistance: VILLAGER_PICK_RADIUS, type: type });
    } catch (e) {
      list = [];
    }
    for (const e of list) {
      const dx = e.location.x - pLoc.x;
      const dy = e.location.y - pLoc.y;
      const dz = e.location.z - pLoc.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDist) {
        bestDist = d2;
        nearest = e;
      }
    }
  }

  if (!nearest) {
    player.sendMessage(`§cРядом нет жителей (в радиусе ${VILLAGER_PICK_RADIUS} блоков).`);
    return;
  }

  const oldVillagerId = country.presidentEntityId;
  if (oldVillagerId && oldVillagerId !== nearest.id) {
    try {
      const old = player.dimension.getEntity(oldVillagerId);
      if (old) old.nameTag = "";
    } catch (e) {
    }
  }

  pushHistory(country, "Житель-президент", true);
  country.president = "Житель-президент";
  country.presidentEntityId = nearest.id;
  saveCountries(countries);

  try {
    nearest.nameTag = `Президент «${country.name}»`;
  } catch (e) {
  }
  try {
    const eq = nearest.getComponent("minecraft:equippable");
    if (eq) eq.setEquipment("Head", new ItemStack("minecraft:golden_helmet"));
  } catch (e) {
  }

  world.sendMessage(`§6[FlagNations] §fПрезидентом страны «${country.name}» стал житель! Теперь у него есть корона и имя.`);
  safePlaySound(player, "random.levelup");
}

function showCountryInfo(player, countryId) {
  const countries = loadCountries();
  const c = findCountryById(countries, countryId);
  if (!c) {
    player.sendMessage("§cСтрана не найдена.");
    return;
  }

  let capital = "разрушена";
  let citizens = 0;
  if (c.capital) {
    capital = `${c.capital.x}, ${c.capital.y}, ${c.capital.z}`;
    citizens = countCitizens(c);
  }

  const hist = Array.isArray(c.presidents) ? c.presidents.slice(-5) : [];
  const histLines = hist.map((p) => {
    const since = fmtDate(p.from);
    const until = p.to ? fmtDate(p.to) : "сейчас";
    return `- ${p.name} (${since} — ${until})`;
  });

  const body =
    `Страна: ${c.name}\n` +
    `Президент: ${presidentLabel(c)}\n` +
    `Основатель: ${c.founder}\n` +
    `Основана: ${fmtDate(c.founded)}\n` +
    `Столица (флаг): ${capital}\n` +
    `Жителей-граждан рядом: ${c.capital ? citizens : 0}\n` +
    (histLines.length ? `\nПрезиденты:\n${histLines.join("\n")}` : "");

  try {
    new MessageFormData()
      .title(`FlagNations — ${c.name}`)
      .body(body)
      .button1("Понятно")
      .button2("Закрыть")
      .show(player)
      .catch(() => {});
  } catch (e) {
  }
}

async function openCountryMenu(player, loc, dimId) {
  let b;
  try {
    b = world.getDimension(dimId).getBlock(loc);
  } catch (e) {
    return;
  }
  if (!b || b.typeId !== FLAG_ID) {
    player.sendMessage("§cФлаг не найден.");
    return;
  }

  const key = keyOf(loc, dimId);
  const countries = loadCountries();
  const country = findCountryByCapital(countries, key);
  const raised = b.permutation.getState(STATE_RAISED) ?? 0;
  const colorIdx = b.permutation.getState(STATE_COLOR) ?? 0;

  let body = `Цвет: ${COLORS[colorIdx].name}\nФлаг: ${RAISED_LABELS[raised]}\n\n`;
  if (country) {
    body +=
      `Страна: ${country.name}\n` +
      `Президент: ${presidentLabel(country)}\n` +
      `Жителей-граждан рядом: ${countCitizens(country)}\n` +
      `Столица: этот флаг`;
  } else {
    body += "Здесь ещё нет страны. Поставьте флаг рядом с деревней (минимум 3 жителя) и основайте страну!";
  }

  const form = new ActionFormData().title("FlagNations").body(body);
  const actions = [];

  if (country) {
    form.button("Информация о стране");
    actions.push("info");
    form.button("Сделать президентом игрока");
    actions.push("pres_player");
    form.button("Сделать президентом жителя");
    actions.push("pres_villager");
  } else {
    form.button("Основать страну");
    actions.push("found");
  }
  form.button("Поднять флаг");
  actions.push("up");
  form.button("Опустить флаг");
  actions.push("down");
  form.button("Закрыть");
  actions.push("close");

  let res;
  try {
    res = await form.show(player);
  } catch (e) {
    return;
  }
  if (!res || res.canceled) return;
  const choice = actions[res.selection];
  if (!choice || choice === "close") return;

  if (choice === "up") {
    moveFlag(player, loc, dimId, 1);
  } else if (choice === "down") {
    moveFlag(player, loc, dimId, -1);
  } else if (choice === "found") {
    await foundCountry(player, loc, dimId);
  } else if (choice === "info") {
    showCountryInfo(player, country.id);
  } else if (choice === "pres_player") {
    await electPlayer(player, country.id);
  } else if (choice === "pres_villager") {
    electVillager(player, country.id);
  }
}

world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
  try {
    const block = ev.block;
    if (!block || block.typeId !== FLAG_ID) return;
    const player = ev.player;
    const item = ev.itemStack;

    const loc = {
      x: Math.floor(block.location.x),
      y: Math.floor(block.location.y),
      z: Math.floor(block.location.z)
    };
    const dimId = block.dimension.id;

    if (item) {
      if (item.typeId === SEAL_ID) {
        ev.cancel = true;
        if (ev.isFirstEvent === false) return;
        if (menuBusy.has(player.id)) return;
        menuBusy.add(player.id);
        system.runTimeout(() => {
          openCountryMenu(player, loc, dimId)
            .catch(() => {})
            .finally(() => {
              menuBusy.delete(player.id);
            });
        }, 15);
        return;
      }

      const dyeIdx = DYE_TO_INDEX[item.typeId];
      if (dyeIdx !== undefined) {
        ev.cancel = true;
        system.run(() => paintFlag(player, loc, dimId, dyeIdx));
        return;
      }
      return;
    }

    ev.cancel = true;
    const delta = player.isSneaking ? -1 : 1;
    system.run(() => moveFlag(player, loc, dimId, delta));
  } catch (e) {
  }
});

world.afterEvents.playerBreakBlock.subscribe((ev) => {
  try {
    const perm = ev.brokenBlockPermutation;
    if (!perm || !perm.type || perm.type.id !== FLAG_ID) return;
    const dimId =
      ev.dimension && ev.dimension.id
        ? ev.dimension.id
        : ev.player && ev.player.dimension
        ? ev.player.dimension.id
        : "minecraft:overworld";
    const key = keyOf(ev.block.location, dimId);
    const countries = loadCountries();
    const c = findCountryByCapital(countries, key);
    if (!c) return;
    c.capital = null;
    saveCountries(countries);
    world.sendMessage(`§c[FlagNations] §fСтолица страны «${c.name}» разрушена! Страна осталась без флага.`);
  } catch (e) {
  }
});

world.afterEvents.entityDie.subscribe((ev) => {
  try {
    const dead = ev.deadEntity;
    if (!dead) return;
    const countries = loadCountries();
    let changed = false;
    for (const c of countries) {
      if (c && c.presidentEntityId && c.presidentEntityId === dead.id) {
        c.presidentEntityId = null;
        c.president = null;
        if (Array.isArray(c.presidents)) {
          const last = c.presidents[c.presidents.length - 1];
          if (last && last.to === null) last.to = Date.now();
        }
        changed = true;
        world.sendMessage(`§c[FlagNations] §fПрезидент страны «${c.name}» погиб. Нужны новые выборы!`);
      }
    }
    if (changed) saveCountries(countries);
  } catch (e) {
  }
});

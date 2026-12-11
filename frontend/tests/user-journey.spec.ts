import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const axeTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

for (const [card, heading, path] of [
  ['План школьника', 'Мой план', '/dashboard'],
  ['План студента колледжа', 'Мой план', '/dashboard'],
  ['Кабинет родителя', 'Кабинет родителя', '/parent'],
]) {
  test(`the home page opens the example «${card}» and lets the visitor exit it`, async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Примеры в один клик' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Смотреть примеры' }).click();
    await expect(page).toHaveURL('/examples');
    const examples = page.getByRole('region', { name: 'Примеры в один клик' });
    await expect(examples.getByRole('heading')).toBeFocused();
    await examples.getByRole('button', { name: new RegExp(card) }).click();
    await expect(page).toHaveURL(path, { timeout: 15_000 });
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Закрыть пример' }).click();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('button', { name: 'Войти' })).toBeVisible();
  });
}

test('the home page hides example controls when the demo is disabled', async ({ page, request }) => {
  const response = await request.get('/api/catalog/meta');
  expect(response.ok()).toBe(true);
  const meta = await response.json();
  await page.route('**/api/catalog/meta', (route) => route.fulfill({ json: { ...meta, demo_enabled: false } }));
  const metaLoaded = page.waitForResponse('**/api/catalog/meta');
  await page.goto('/');
  await metaLoaded;
  const start = page.getByRole('button', { name: 'Подобрать маршрут' });
  await expect(start).toBeVisible();
  await expect(page.getByRole('button', { name: 'Смотреть примеры' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Примеры в один клик' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Сравнить планы' })).toHaveCount(0);
});

test('the desktop home page uses T-Bank Tinkoff Sans typography, shows landing sections and passes accessibility check', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Смотреть примеры' })).toBeVisible();
  const title = page.getByRole('heading', { name: 'Куда пойти учиться?' });
  await expect(title).toHaveCSS('font-family', /^["']?Tinkoff Sans/);
  await expect(title).toHaveCSS('font-weight', '400');
  await expect(page.locator('body')).toHaveCSS('font-family', /^["']?Tinkoff Sans/);
  expect(await page.evaluate(async () => {
    const faces = await document.fonts.load('400 48px "Tinkoff Sans"');
    return faces.some((face) => face.status === 'loaded');
  })).toBe(true);
  await expect(page.getByRole('heading', { name: 'Для кого Т-Навигация' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Как это работает' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Сервисы и возможности' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Частые вопросы' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Начать как школьник' })).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a school student can complete the 3-interest adaptive quiz, read the guide, build a plan, adjust hours and register on a phone', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Куда пойти учиться?' })).toBeVisible();
  await page.getByRole('button', { name: 'Подобрать маршрут' }).press('Enter');
  await expect(page).toHaveURL('/start');
  await expect(page.getByRole('heading', { name: 'Выберите вашу роль' })).toBeFocused();
  await page.getByRole('button', { name: /^Школьник/ }).click();
  await page.getByRole('button', { name: /^Пока не знаю \/ нет цели/ }).click();

  // Шаг 1 теста: выбор до 3 интересов
  await expect(page.getByRole('heading', { name: 'Какие сферы вам интересны?' })).toBeFocused();
  await page.getByRole('button', { name: /^Программирование и цифровые технологии/ }).click();
  await page.getByRole('button', { name: /^Дизайн, рисование и визуальный стиль/ }).click();
  await expect(page.getByText('Выбрано 2 из 3')).toBeVisible();
  await page.getByRole('button', { name: 'Перейти к вопросам →' }).click();

  // 3 связных вопроса строго по выбранным интересам
  await page.getByRole('button', { name: /Написать логику сервиса/ }).click();
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await page.getByRole('button', { name: /Самостоятельно разбираться в коде/ }).click();
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await page.getByRole('button', { name: /Запустить работающее приложение/ }).click();
  await page.getByRole('button', { name: 'Показать результат →' }).click();
  await page.getByRole('button', { name: /Информационные технологии и разработка/ }).click();

  // Анкета с понятными формулировками (выбранная отрасль не спрашивается повторно)
  await expect(page.getByRole('heading', { name: 'Класс и цель поступления' })).toBeVisible();
  await expect(page.getByText('Информационные технологии и разработка')).toBeVisible();
  await expect(page.getByLabel('Город, в котором вы планируете учиться')).toHaveCount(0);
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await expect(page).toHaveURL('/form/location');
  await page.getByLabel('Город, в котором вы планируете учиться').fill('Казань');
  await page.getByRole('option', { name: /^Казань/ }).click();
  await expect(page.getByText(/В этом городе:/)).toBeVisible();
  await page.getByRole('spinbutton', { name: /Средний балл аттестата/ }).fill('5');
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await expect(page).toHaveURL('/form/pace');
  await expect(page.getByLabel('Город, в котором вы планируете учиться')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByLabel('Город, в котором вы планируете учиться')).toHaveValue('Казань');
  await page.getByRole('button', { name: 'Дальше →' }).click();

  // Поиск и выбор навыка
  await page.getByRole('searchbox', { name: 'Поиск навыков' }).fill('Python');
  await page.getByRole('button', { name: '+ Python' }).click();
  await expect(page.getByRole('button', { name: 'Убрать навык Python' })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Python' })).toHaveCount(0);

  const free = page.getByRole('button', { name: 'Только бесплатно' });
  await expect(free).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Своя сумма' }).click();
  const amount = page.getByRole('spinbutton', { name: 'Сумма, ₽' });
  await amount.fill('220000');
  await expect(amount).toHaveValue('220000');
  await amount.press('End');
  await amount.press('Backspace');
  await expect(amount).toHaveValue('22000');
  await free.click();
  await expect(amount).toHaveCount(0);
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);

  const submitted = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/profiles'));
  await page.getByRole('button', { name: 'Показать варианты →' }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ city: 'Казань', gpa: 5, budget_rub: 0, skills: ['Python'] });

  // Инструкция перед переходом к плану
  await expect(page).toHaveURL('/dashboard/guide');
  await expect(page.getByRole('heading', { name: 'Как устроен ваш план подготовки' })).toBeVisible();
  await page.getByRole('button', { name: 'Понятно, перейти к выбору программ →' }).click();

  await expect(page.getByRole('heading', { name: 'Ваши варианты' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Колледжи в г. Казань' })).toBeVisible();
  const kazanCollege = page.getByRole('checkbox', { name: /МЦК-КТИТС/ });
  if (await kazanCollege.count() === 0) {
    await page.getByRole('button', { name: 'Показать ещё варианты' }).click();
  }
  await kazanCollege.check();
  await page.getByRole('button', { name: 'Собрать план (1) →' }).click();
  const planTitle = page.getByRole('heading', { name: 'Мой план' });
  await expect(planTitle).toBeFocused();
  await expect(page.getByRole('slider')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Отметить выполненным' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Отметить выполненным' }).first().click();
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');
  await expect(page.getByRole('heading', { name: 'Весь маршрут по шагам' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Снять отметку с шага 1/ })).toBeVisible();
  await page.getByRole('button', { name: 'Настройки плана' }).click();
  await expect(page).toHaveURL('/dashboard/settings');

  const pace = page.getByRole('slider', { name: 'Часов подготовки в неделю' });
  const update = page.waitForResponse((response) => /\/api\/plans\/\d+\/hours$/.test(response.url()) && response.ok());
  await pace.press('ArrowRight');
  await update;
  await expect(pace).toHaveAttribute('aria-valuetext', '6 ч в неделю');
  await expect(pace).toHaveAttribute('aria-disabled', 'false');
  const paceBounds = (await pace.boundingBox())!;
  const pointerUpdate = page.waitForResponse((response) => /\/api\/plans\/\d+\/hours$/.test(response.url()) && response.ok());
  await pace.click({ position: { x: paceBounds.width / 2, y: paceBounds.height / 2 } });
  const applied = await (await pointerUpdate).json();
  const hours = String(applied.profile.hours_per_week);
  expect(Number(hours)).toBeGreaterThan(6);
  await expect(pace).toHaveValue(hours);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.reload();
  await expect(pace).toHaveValue(hours);
  await page.getByRole('button', { name: '← К плану' }).click();
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');

  await page.getByRole('button', { name: 'Сохранить план' }).click();
  await expect(page.getByRole('heading', { name: 'Регистрация' })).toBeVisible();
  await page.getByLabel('Как к вам обращаться').fill('Артём');
  await page.getByLabel('Email').fill('mobile-journey@example.org');
  await page.getByLabel('Пароль').fill('mobile-journey-password');
  await page.getByRole('button', { name: 'Создать аккаунт →' }).click();
  await expect(planTitle).toBeVisible();
  await page.reload();
  await expect(planTitle).toBeVisible();
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');

  // Проверка левого бургер-меню и Личного кабинета
  await page.getByRole('button', { name: 'Открыть меню' }).click();
  const drawer = page.getByRole('dialog', { name: 'Меню навигации' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL('/profile');
  await expect(page.getByRole('heading', { name: 'Личный кабинет' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Артём' })).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a 10th grader can choose a detailed university admission pathway', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Подобрать маршрут' }).click();
  await page.getByRole('button', { name: /^Школьник/ }).click();
  await page.getByRole('button', { name: /^Уже знаю цель/ }).click();
  await page.getByRole('button', { name: /Информационные технологии и разработка/ }).click();
  await page.getByRole('button', { name: 'Указать параметры поступления →' }).click();

  await page.getByLabel(/Класс, в котором вы учитесь/).selectOption('11');
  await page.getByLabel(/Куда вы планируете поступать/).selectOption('vuz');
  await expect(page.getByText('Как вы планируете поступать в вуз?')).toBeVisible();
  const olympiadTrack = page.getByRole('button', { name: /По олимпиадам/ });
  await expect(olympiadTrack).toBeVisible();
  await olympiadTrack.click();
  await expect(olympiadTrack).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Дальше →' }).click();

  // Шаг 2: переезд + общежитие + предметы ЕГЭ + пробник
  await page.getByRole('button', { name: 'Готов к переезду (любой город)' }).click();
  await page.getByLabel(/Нужно общежитие/).check();
  await page.getByRole('button', { name: '+ Информатика' }).click();
  await page.getByRole('spinbutton', { name: /Примерный балл по пробникам ЕГЭ/ }).fill('255');
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a college student seeking an internship skips specialty code and tuition budget', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Начать как студент' }).click();
  await expect(page.getByRole('heading', { name: 'Что вы планируете после колледжа?' })).toBeVisible();
  await page.getByRole('button', { name: /^Найти стажировку/ }).click();
  await expect(page.getByText('Цель после колледжа')).toBeVisible();
  await expect(page.getByLabel(/Специальность в колледже/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await expect(page.getByLabel(/Планируемый год поступления/)).toHaveCount(0);
  await page.getByLabel(/Удобный формат/).selectOption('Гибрид');
  await page.getByRole('button', { name: 'Только оплачиваемая' }).click();
  await page.getByLabel(/Уже есть готовое резюме/).check();
  await page.getByRole('button', { name: 'Дальше →' }).click();
  await expect(page.getByText('Бюджет на обучение в год')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a parent can import a child’s selection before filling out the form', async ({ page, request }) => {
  const created = await request.post('/api/profiles', { data: { city: 'Казань', gpa: 4.7 } });
  expect(created.ok()).toBe(true);
  const { profile, token } = await created.json();
  const shared = await request.post(`/api/profiles/${profile.id}/share`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(shared.ok()).toBe(true);
  const { code } = await shared.json();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Подобрать маршрут' }).click();
  await page.getByRole('button', { name: /^Родитель/ }).click();
  await expect(page.getByRole('heading', { name: 'О ребёнке и цели обучения' })).toBeVisible();
  await page.getByRole('button', { name: 'Ввести код от ребёнка' }).click();
  await page.getByLabel('Одноразовый код подборки').fill(code);
  await page.getByRole('button', { name: 'Открыть подборку' }).click();
  await expect(page.getByRole('heading', { name: 'Кабинет родителя' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ребёнок' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Ближайшие сроки' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Сроки и документы' }).click();
  await expect(page).toHaveURL('/parent/dates');
  await expect(page.getByRole('heading', { name: 'Ближайшие сроки' })).toBeVisible();
  await page.getByRole('button', { name: '← К маршруту ребёнка' }).click();
  await page.getByRole('button', { name: 'Расходы и шансы' }).click();
  await expect(page).toHaveURL('/parent/costs');
  await expect(page.getByRole('heading', { name: 'Расходы и шансы' })).toBeVisible();
});

test('all-Russia catalog lets users filter universities, colleges and internships by any Russian city', async ({ page }) => {
  await page.goto('/catalog');
  await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Разделы каталога' }).getByRole('button')).toHaveCount(3);
  const cityInput = page.getByRole('combobox', { name: 'Город' });
  await cityInput.click();
  await cityInput.fill('Краснодар');
  await page.getByRole('listbox', { name: 'Города России' }).getByRole('option', { name: /^Краснодар / }).click();
  await expect(page.getByRole('status')).toContainText('г. Краснодар');
  await expect(page.locator('.directory-list').getByRole('listitem').first()).toBeVisible();
  await page.getByRole('button', { name: 'Колледжи', exact: true }).click();
  await expect(page.locator('.directory-list').getByRole('listitem').first()).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a student choosing Орёл sees local Орёл colleges first, hides other cities in relocation block, and builds a plan', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Подобрать маршрут' }).click();
  await page.getByRole('button', { name: /^Школьник/ }).click();
  await page.getByRole('button', { name: /^Уже знаю цель/ }).click();
  await page.getByRole('button', { name: /Информационные технологии и разработка/ }).click();
  await page.getByRole('button', { name: 'Указать параметры поступления →' }).click();
  await page.getByRole('button', { name: 'Дальше →' }).click();

  const cityInput = page.getByLabel('Город, в котором вы планируете учиться');
  await cityInput.fill('орел');
  await page.getByRole('listbox', { name: 'Города России' }).getByRole('option', { name: /^Орёл / }).click();
  await page.getByRole('button', { name: 'Дальше →' }).click();

  // Добавляем достижение в портфолио ДО подбора вариантов и сборки плана (без кода диплома — тема определяется сама)
  await page.getByRole('button', { name: '+ Добавить достижение' }).click();
  await page.getByLabel('Тип достижения').selectOption('olympiad');
  await page.getByLabel('Название олимпиады и предмет').fill('Призёр олимпиады по информатике');
  await expect(page.getByText('Зачтётся в плане по темам')).toBeVisible();
  await expect(page.getByText(/Информатика: логика/)).toBeVisible();
  await page.getByRole('button', { name: '+ Добавить в портфолио' }).click();
  await expect(page.getByRole('button', { name: /Убрать достижение Призёр олимпиады по информатике/ })).toBeVisible();

  await page.getByRole('button', { name: 'Показать варианты →' }).click();
  await page.getByRole('button', { name: 'Понятно, перейти к выбору программ →' }).click();

  await expect(page.getByText('Портфолио учтено при подборе (1)')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Колледжи в г. Орёл' })).toBeVisible();
  await expect(page.getByText('ИТ-Колледж «Сириус»')).not.toBeVisible();
  await expect(page.getByText(/медицинский колледж/i)).not.toBeVisible();
  await expect(page.getByText(/музыкальный колледж/i)).not.toBeVisible();
  await expect(page.getByText(/Варианты в других городах \(с переездом\)/)).toBeVisible();

  await page.getByRole('checkbox', { name: /Выбрать Орловск/ }).first().check();
  await page.getByRole('button', { name: 'Собрать план (1) →' }).click();
  await expect(page.getByRole('heading', { name: 'Мой план' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Весь маршрут по шагам' })).toBeVisible();
  // Диплом олимпиады по информатике автоматически зачёл Шаг 1, поэтому в фокусе сразу Шаг 2
  await expect(page.getByText('Выполнено 1 из 5')).toBeVisible();
  await expect(page.getByText(/^Шаг 2 из /)).toBeVisible();
  await page.getByRole('button', { name: 'Предыдущий шаг', exact: true }).click();
  await expect(page.getByText(/^Шаг 1 из /)).toBeVisible();
  await expect(page.getByText(/Зачтено достижением «Призёр олимпиады по информатике»/)).toBeVisible();
  await page.getByRole('button', { name: 'Следующий шаг', exact: true }).click();
  await expect(page.getByText(/^Шаг 2 из /)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Отметить выполненным' })).toBeVisible();
  await page.getByRole('button', { name: 'Сроки и документы' }).click();
  await expect(page).toHaveURL('/dashboard/dates');
  await expect(page.getByRole('heading', { name: 'Чек-лист документов' })).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

test('a visitor can build a plan directly from a Catalog card and archive/restore it when changing goal', async ({ page }) => {
  await page.goto('/catalog');
  await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
  const cityInput = page.getByRole('combobox', { name: 'Город' });
  await cityInput.click();
  await cityInput.fill('Краснодар');
  await page.getByRole('listbox', { name: 'Города России' }).getByRole('option', { name: /^Краснодар / }).click();
  await expect(page.locator('.directory-list').getByRole('listitem').first()).toBeVisible();

  // Собираем план напрямую из карточки вуза в Каталоге
  await page.locator('.directory-list').getByRole('button', { name: /^В план — / }).first().click();
  await expect(page).toHaveURL('/dashboard', { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Мой план' })).toBeVisible();
  await page.getByRole('button', { name: 'Отметить выполненным' }).first().click();
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');

  // Нажимаем «Сменить цель» в настройках плана — план уходит в историю в Личном кабинете и восстанавливается в 1 клик
  await page.getByRole('button', { name: 'Настройки плана' }).click();
  await page.getByRole('button', { name: 'Сменить цель' }).click();
  await expect(page).toHaveURL('/start');
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: /История прошлых планов \(1\)/ })).toBeVisible();
  await page.getByRole('button', { name: 'Вернуться к плану' }).click();
  await expect(page).toHaveURL('/dashboard');
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');
  expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
});

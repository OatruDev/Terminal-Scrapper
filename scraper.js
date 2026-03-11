const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

const client = axios.create({
    timeout: 30000,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    }
});

function analizarTienda($, tienda) {
    let precio = 0;
    let tieneStock = false;
    let esIngles = false;
    const html = $('body').text().toLowerCase();
    const titulo = $('h1').text().toLowerCase();
    
    if (titulo.includes('english') || titulo.includes('(en)') || titulo.includes('en/')) esIngles = true;

    if (tienda === 'games-island') {
        precio = parseFloat($('meta[itemprop="price"]').attr('content')) || 0;
        const btn = $('.buy-widget-container .btn-buy').text().toLowerCase();
        tieneStock = precio > 0 && !btn.includes('notify');
    } 
    else if (tienda === 'lichcards') {
        const precioRaw = $('.price-item--sale').first().text() || $('.price-item--regular').first().text();
        precio = parseFloat(precioRaw.replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
        tieneStock = !$('.product-form__submit').prop('disabled') && !html.includes('sold out');
    } 
    else if (tienda === 'manavortex') {
        const precioRaw = $('.woocommerce-Price-amount').first().text();
        precio = parseFloat(precioRaw.replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
        tieneStock = !$('.out-of-stock').length && !html.includes('agotado');
    }
    return { precio, tieneStock, esIngles };
}

async function obtenerEV(setCode, sobres) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        if (precios.length === 0) return 0;
        const avgValue = precios.reduce((a, b) => a + b, 0) / precios.length;
        return parseFloat((avgValue * sobres * 0.7).toFixed(2));
    } catch (e) { return 0; }
}

async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let nuevosDatos = false;

    for (const item of config) {
        try {
            console.log(`> Polling ${item.tienda}...`);
            const response = await client.get(item.url);
            const $ = cheerio.load(response.data);
            const info = analizarTienda($, item.tienda);

            if (!info.tieneStock) continue;

            const evCaja = await obtenerEV(item.setCode, item.sobres);
            const precioSobre = parseFloat((info.precio / item.sobres).toFixed(2));
            
            // Lógica de envíos actualizada
            let envio = 6.00;
            if (item.tienda === 'games-island') envio = 15.00;
            if (item.tienda === 'manavortex') envio = 5.95;
            if (item.tienda === 'lichcards' && info.precio >= 50) envio = 0;

            const total = parseFloat((info.precio + envio).toFixed(2));

            db.push({
                fecha: timestamp,
                sku: item.sku,
                nombre: item.nombre,
                precioSobre,
                precioCaja: info.precio,
                ev: evCaja,
                envio,
                total, // Nueva columna
                link: item.url
            });
            nuevosDatos = true;
        } catch (err) { console.error(`[X] Error ${item.sku}`); }
    }

    if (nuevosDatos) {
        fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-150), null, 2));
    }
}
run();
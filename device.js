const dialog = document.querySelector("#device-dialog");
const message = document.querySelector("#device-message");
const result = document.querySelector("#device-result");
const link = document.querySelector("#device-link");
const qr = document.querySelector("#device-qr");
const networks = document.querySelector("#device-networks");
const select = document.querySelector("#device-network");
let choices = [];
let request;

function showAddress() {
  const choice = choices[select.selectedIndex];
  link.href = choice.url;
  link.textContent = choice.url;
  qr.src = choice.qr;
}

select.addEventListener("change", showAddress);
dialog.addEventListener("close", () => request?.abort());
document.querySelector("#open-device").addEventListener("click", async () => {
  request = new AbortController();
  const { signal } = request;
  result.hidden = true;
  message.hidden = false;
  message.textContent = "Получаем адрес Mac…";
  dialog.showModal();
  try {
    const response = await fetch("./device-links.json", { cache: "no-store", signal });
    if (!response.ok) throw new Error("address-list");
    choices = await response.json();
    if (signal.aborted) return;
    if (!choices.length) {
      message.textContent = "Подключите Mac и устройство к одной сети и откройте это окно ещё раз.";
      return;
    }
    select.replaceChildren(...choices.map(choice => new Option(choice.label)));
    networks.hidden = choices.length < 2;
    showAddress();
    message.hidden = true;
    result.hidden = false;
  } catch (error) {
    if (!signal.aborted) {
      message.textContent = "Адрес недоступен. Откройте страницу с сервера, запущенного командой python3 server.py.";
    }
  }
});

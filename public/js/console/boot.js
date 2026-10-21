import { boot } from './shell.js';
const role = document.querySelector('script[data-role]').dataset.role;
boot(document.getElementById('app'), role);

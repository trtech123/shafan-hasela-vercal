// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,beforeEach,describe,expect,test,vi} from 'vitest';

const state=vi.hoisted(()=>({role:'admin',productSite:'עכו',devices:[],navigate:vi.fn(),start:vi.fn(),physical:vi.fn(),direct:vi.fn(),availability:vi.fn()}));
const productId='11111111-1111-4111-8111-111111111111';
const orderId='33333333-3333-4333-8333-333333333333';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
vi.mock('@/lib/AuthContext',()=>({useAuth:()=>({user:{role:state.role,id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}})}));
vi.mock('react-router-dom',()=>({useLocation:()=>({search:''}),useNavigate:()=>state.navigate}));
vi.mock('@/api/supabaseClient',()=>({supabase:{from:table=>({select:()=>({eq:async()=>({data:table==='products'
  ?[{id:'11111111-1111-4111-8111-111111111111',name:'Water',price:1,site:state.productSite,status:'פעיל'}]
  :[{id:'22222222-2222-4222-8222-222222222222',name:'Climb',price_per_person:1,status:'פעיל'}],error:null})})})}}));
vi.mock('@/components/cashregister/ActivityGrid',()=>({default:({activities,onAdd})=><div>{activities.map(item=><button key={item.id} onClick={()=>onAdd(item)}>add service</button>)}</div>}));
vi.mock('@/components/cashregister/ProductGrid',()=>({default:({products,onAdd})=><div>{products.map(item=><button key={item.id} onClick={()=>onAdd(item)}>add product</button>)}</div>}));
vi.mock('@/components/cashregister/Cart',()=>({default:({onCheckout,onLinkOrder})=><div><button onClick={onCheckout}>checkout</button><button onClick={()=>onLinkOrder({id:orderId,order_number:'ORD-1'})}>link order</button></div>}));
vi.mock('@/components/cashregister/PaymentScreen',()=>({default:({onPelecard,pelecardEnabled,onPhysicalTerminal,physicalTerminalVisible,physicalTerminalEnabled,physicalTerminalSelectable,physicalWalkinEnabled,onAccountingSiteChange})=><><button onClick={()=>onAccountingSiteChange('עכו')}>choose site</button><button disabled={!pelecardEnabled} onClick={()=>onPelecard({kind:'person',name:'Test Customer',identity:'123456782',email:'test@example.com'})}>Pelecard</button><button onClick={()=>onPelecard({kind:'walkin'})}>Unverified walkin credit</button>{physicalTerminalVisible&&<><button disabled={!physicalTerminalSelectable} onClick={physicalTerminalEnabled?onPhysicalTerminal:()=>{}}>Physical</button><button disabled={!physicalWalkinEnabled} onClick={()=>onPhysicalTerminal({kind:'walkin'})}>General physical</button></>}</>}));
vi.mock('@/components/cashregister/ReceiptScreen',()=>({default:()=>null}));
vi.mock('sonner',()=>({toast:{error:vi.fn()}}));
vi.mock('@/payments/posPayments',async importOriginal=>({...(await importOriginal()),startPosCheckout:(...args)=>state.start(...args)}));
vi.mock('@/payments/physical/client',()=>({startHostedPhysical:(...args)=>state.physical(...args),
  startDirectPhysical:(...args)=>state.direct(...args),getPhysicalAvailability:(...args)=>state.availability(...args),
  requestPhysicalPayment:vi.fn(async()=>state.devices)}));
import CashRegister from './CashRegister';

async function addVerifiedProduct(){
  await screen.findByText('add service');
  fireEvent.click(screen.getByText('מוצרים'));
  fireEvent.click(screen.getByText('add product'));
}

beforeEach(()=>{
  state.devices=[{registerNumber:'004',workstationCode:'GENERAL',model:'CT20',label:'CT20',accountingSite:'עכו'}];
  state.availability.mockImplementation(async()=>({visible:true,ready:true,
    route:import.meta.env.VITE_PELECARD_PHYSICAL_DIRECT_ENABLED==='true'?'direct':'hosted'}));
});
afterEach(()=>{cleanup();state.navigate.mockReset();state.start.mockReset();state.physical.mockReset();state.direct.mockReset();state.availability.mockReset();state.role='admin';state.productSite='עכו';vi.unstubAllEnvs();sessionStorage.clear();localStorage.clear()});
describe('Cash Register hosted routes',()=>{
  test('uses the chosen station site for a mixed product and activity cart',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    state.devices.push({registerNumber:'006',workstationCode:'ACRE_CAFE',model:'CT20',label:'Cafe',accountingSite:'קפה אקסטרים'});
    localStorage.setItem('pelecard.physicalWorkstation.v1','ACRE_CAFE');
    state.direct.mockResolvedValue({state:'reserved',route:'direct',registerNumber:'006',amountMinor:200});
    render(<CashRegister/>);fireEvent.click(await screen.findByText('add service'));
    await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));
    const physical=await screen.findByText('Physical');
    await waitFor(()=>expect(physical).toBeEnabled());
    fireEvent.click(physical);
    await waitFor(()=>expect(state.direct).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
      workstationCode:'ACRE_CAFE',cart:expect.objectContaining({site:'קפה אקסטרים',lines:[
        {kind:'service',id:'22222222-2222-4222-8222-222222222222',qty:1},{kind:'product',id:productId,qty:1}]})})));
    expect(screen.getByText('Pelecard')).toBeDisabled();
  });
  test('rejects direct UI invocation of unverified general-customer credit',async()=>{
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    fireEvent.click(screen.getByText('Unverified walkin credit'));
    expect(state.start).not.toHaveBeenCalled();
  });
  test('the backend cashier role can use hosted POS checkout',async()=>{
    state.role='cashier';
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    expect(screen.getByText('Pelecard')).toBeEnabled();
  });
  test('all existing cashiers can select physical method while dispatch is off',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    state.role='קופאי';
    state.availability.mockResolvedValue({visible:true,ready:false,route:'direct'});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    await waitFor(()=>expect(state.availability).toHaveBeenCalled());
    expect(screen.getByText('Physical')).toBeEnabled();
    fireEvent.click(screen.getByText('Physical'));
    expect(state.direct).not.toHaveBeenCalled();
  });
  test('admin can select physical method while dispatch is off',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    state.availability.mockResolvedValue({visible:true,ready:false,route:'direct'});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    expect(await screen.findByText('Physical')).toBeEnabled();
    fireEvent.click(screen.getByText('Physical'));
    expect(state.direct).not.toHaveBeenCalled();
  });
  test.each(['אחמ"ש','מדריך','instructor'])('%s cannot select standalone physical or digital checkout',async role=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    state.role=role;
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    expect(screen.queryByText('Physical')).not.toBeInTheDocument();
    expect(screen.getByText('Pelecard')).toBeDisabled();
  });
  test('unaccepted standalone physical route stays hidden while digital remains available',async()=>{
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','false');
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    expect(screen.queryByText('Physical')).not.toBeInTheDocument();
    expect(screen.getByText('Pelecard')).toBeEnabled();
    expect(state.physical).not.toHaveBeenCalled();
  });
  test('physical cart starts hosted EMV directly after the Pay click',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    state.physical.mockResolvedValue({state:'pending',route:'hosted',redirectUrl:'https://gateway21.pelecard.biz/PaymentGW?transactionId=22222222-2222-4222-8222-222222222222'});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    await waitFor(()=>expect(screen.getByText('Physical')).toBeEnabled());
    fireEvent.click(screen.getByText('Physical'));
    await waitFor(()=>expect(state.physical).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
      requestKey:expect.stringMatching(uuid),cart:{site:'עכו',lines:[{kind:'product',id:productId,qty:1}],discount:null}})));
    expect(state.navigate).not.toHaveBeenCalledWith('/payment/physical',expect.anything());
  });
  test('direct activation queues standalone cart without opening hosted EMV',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    state.direct.mockResolvedValue({state:'reserved',route:'direct',registerNumber:'004',amountMinor:100,saleId:null});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    await waitFor(()=>expect(screen.getByText('Physical')).toBeEnabled());
    fireEvent.click(screen.getByText('Physical'));
    await waitFor(()=>expect(state.direct).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
      requestKey:expect.stringMatching(uuid),cart:{site:'עכו',lines:[{kind:'product',id:productId,qty:1}],discount:null}})));
    expect(state.physical).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('pelecard.physicalPending.v1'))).toMatchObject({mode:'direct',orderId:null});
  });
  test('general customer J4 is invisible to dispatch until both UI and server capability agree',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_WALKIN_ENABLED','true');
    state.availability.mockResolvedValue({visible:true,ready:true,route:'direct',walkinReady:false});
    state.direct.mockResolvedValue({state:'reserved',route:'direct',registerNumber:'004',amountMinor:100,saleId:null});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    await waitFor(()=>expect(screen.getByText('General physical')).toBeDisabled());
    expect(state.direct).not.toHaveBeenCalled();
  });
  test('verified general customer J4 passes only the general customer marker',async()=>{
    vi.stubEnv('VITE_STANDALONE_CT20_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED','true');
    vi.stubEnv('VITE_PELECARD_PHYSICAL_WALKIN_ENABLED','true');
    state.availability.mockResolvedValue({visible:true,ready:true,route:'direct',walkinReady:true});
    state.direct.mockResolvedValue({state:'reserved',route:'direct',registerNumber:'004',amountMinor:100,saleId:null});
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));
    const button = await screen.findByText('General physical');
    await waitFor(()=>expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(()=>expect(state.direct).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({billing:{kind:'walkin'}})));
  });
  test('standalone product cart starts hosted checkout from the Pay click',async()=>{
    state.start.mockResolvedValue({canResume:true,redirectUrl:'https://gateway20.pelecard.biz/PaymentGW?transactionId=11111111-1111-4111-8111-111111111111'});
    render(<CashRegister/>);await screen.findByText('add service');
    fireEvent.click(screen.getByText('מוצרים'));fireEvent.click(screen.getByText('add product'));
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));fireEvent.click(screen.getByText('Pelecard'));
    await waitFor(()=>expect(state.start).toHaveBeenCalledWith(expect.anything(),{requestKey:expect.stringMatching(uuid),cart:{site:'עכו',lines:[{kind:'product',id:productId,qty:1}],discount:null},billing:{kind:'person',name:'Test Customer',identity:'123456782',email:'test@example.com'}}));
    expect(state.navigate).not.toHaveBeenCalledWith('/payment/pos',expect.anything());
  });
  test('standalone activity without a stored site cannot start a charge',async()=>{
    state.start.mockResolvedValue({canResume:true,redirectUrl:'https://gateway20.pelecard.biz/PaymentGW?transactionId=11111111-1111-4111-8111-111111111111'});
    render(<CashRegister/>);await screen.findByText('add service');fireEvent.click(screen.getByText('add service'));
    fireEvent.click(screen.getByText('checkout'));
    expect(screen.getByText('Pelecard')).toBeDisabled();
    fireEvent.click(screen.getByText('Pelecard'));
    expect(state.start).not.toHaveBeenCalled();
  });
  test('repeat click cannot start a second attempt',async()=>{
    state.start.mockImplementation(()=>new Promise(()=>{}));
    render(<CashRegister/>);await addVerifiedProduct();
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));fireEvent.click(screen.getByText('Pelecard'));fireEvent.click(screen.getByText('Pelecard'));
    expect(state.start).toHaveBeenCalledTimes(1);
  });
  test('linked order opens cashier collection, and shift manager cannot start hosted checkout',async()=>{
    render(<CashRegister/>);await screen.findByText('add service');fireEvent.click(screen.getByText('add service'));
    fireEvent.click(screen.getByText('link order'));expect(state.navigate).toHaveBeenCalledWith(`/cashregister?orderId=${orderId}`);
    cleanup();state.navigate.mockReset();state.role='אחמ"ש';
    render(<CashRegister/>);await screen.findByText('add service');fireEvent.click(screen.getByText('add service'));
    fireEvent.click(screen.getByText('checkout'));fireEvent.click(screen.getByText('choose site'));expect(screen.getByText('Pelecard')).toBeDisabled();
    await waitFor(()=>expect(state.navigate).not.toHaveBeenCalled());
  });
});

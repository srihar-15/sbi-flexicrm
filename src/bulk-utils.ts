export async function assignSequentially<T>(items:T[], assign:(item:T)=>Promise<void>):Promise<{confirmed:number;complete:boolean}> {
 let confirmed=0;
 for(const item of items){try{await assign(item);confirmed++;}catch{return {confirmed,complete:false};}}
 return {confirmed,complete:true};
}
